/* Service worker de FORJA: hace que la app se pueda ABRIR sin internet.
   Sin esto, sin señal no hay ni siquiera página — el navegador no tiene
   de dónde bajar index.html/bundle.js. Estrategia: red primero, y si la
   red falla (o no hay conexión), se sirve la última copia buena que
   quedó guardada en la caché de una visita anterior con conexión.

   Solo intercepta pedidos GET del propio origen (el shell de la app:
   index.html, bundle.js, manifest, íconos). Nunca toca las llamadas a
   Supabase ni a la API de Anthropic — esas siguen su curso normal y las
   maneja el respaldo local de sGet/sSet/sDel dentro de la app. */
// v5: se sube el nombre de la caché para BORRAR de raíz cualquier copia
// vieja del shell (index.html/bundle anteriores). El handler de "activate"
// elimina todas las cachés cuyo nombre no sea el actual, así que subir
// este número deja fuera, y para siempre, versiones cacheadas antiguas
// (p. ej. la pantalla "¿Quién entra?" previa al login). Combinado con el
// skipWaiting/clients.claim de abajo, el auto-recargar de index.html, y
// (desde v238) el "extractor de emergencia" al principio de index.html
// que directamente desregistra cualquier service worker viejo y borra
// toda la Cache Storage sin esperar el ciclo propio de actualización, un
// dispositivo que abría la versión vieja pasa a la nueva sin intervención.
// v6: se agregan los handlers de "push"/"notificationclick" (recordatorios
// reales de comida/suplemento/química, con el teléfono guardado). Subir el
// número no borra nada nuevo — el cache-busting de arriba es por el shell,
// no por el código del propio worker — pero sirve para que quede registrado
// cuándo se agregó esta capacidad.
const CACHE_NAME = "forja-shell-v7";
const SHELL_URLS = ["/", "/index.html", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => {}) // si alguna falla (ej. sin red en el primer install), no bloquea el resto
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    // Había una caché de una versión anterior: quien tenga la app abierta (por ejemplo una pestaña de Safari que
    // quedó con una copia vieja) la recarga UNA vez para pasar a la versión actual. En una instalación nueva no hay
    // nada viejo, así que no recarga (y no puede entrar en un bucle: este service worker ya queda activo).
    const habiaViejo = names.some((n) => n !== CACHE_NAME);
    await Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)));
    await self.clients.claim();
    if (habiaViejo) {
      const cs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      cs.forEach((c) => { try { c.navigate(c.url); } catch (e) {} });
    }
  })());
});

// Lo que NO cambia para una URL dada: bundle.js?v=NN, los trozos con hash
// y el catálogo con ?v=. Para estos, caché primero: si ya está guardado
// se sirve al instante sin esperar a la red (antes cada apertura esperaba
// al servidor aunque tuviera el archivo idéntico guardado — en la red de
// un gimnasio eso son segundos). index.html y config.js siguen yendo a la
// red primero, que es lo que hace llegar las versiones nuevas.
const esInmutable = (url) =>
  url.pathname === "/bundle.js" || url.pathname === "/catalogo-ejercicios.json" || /^\/chunk-[^/]+\.js$/.test(url.pathname);

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // los POST/DELETE a Supabase pasan de largo
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase, Anthropic, fuentes: intactos

  if (esInmutable(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          // Una versión nueva de bundle.js deja huérfanos los trozos de la
          // anterior (tienen otro hash): se limpian al guardar el bundle
          // nuevo, y los trozos vigentes se vuelven a guardar al pedirse.
          const keys = await cache.keys();
          const viejas = keys.filter((k) => {
            const ku = new URL(k.url);
            if (ku.origin !== url.origin) return false;
            if (ku.pathname === url.pathname) return ku.search !== url.search;
            return url.pathname === "/bundle.js" && /^\/chunk-[^/]+\.js$/.test(ku.pathname);
          });
          await Promise.all(viejas.map((k) => cache.delete(k)));
          cache.put(req, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          // bundle.js se pide con ?v=NN distinto en cada build (para saltar
          // el Cache-Control: immutable del CDN) — cache.put lo guarda con
          // esa URL exacta como clave, así que sin este borrado la caché
          // del service worker iba acumulando UNA ENTRADA POR CADA VERSIÓN
          // visitada alguna vez, para siempre. El respaldo de más abajo usa
          // ignoreSearch (necesario: no sabe qué ?v= pedir sin red), y con
          // varias versiones conviviendo, matchear por ruta sin importar la
          // query es ambiguo — puede devolver una vieja en vez de la última
          // buena. Por eso, antes de guardar la nueva, se borra cualquier
          // otra copia de esta misma ruta.
          const stale = (await cache.keys()).filter((k) => {
            const ku = new URL(k.url);
            return ku.origin === url.origin && ku.pathname === url.pathname && ku.search !== url.search;
          });
          await Promise.all(stale.map((k) => cache.delete(k)));
          cache.put(req, fresh.clone());
        }
        return fresh;
      } catch (e) {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === "navigate") {
          const shell = await cache.match("/index.html", { ignoreSearch: true });
          if (shell) return shell;
        }
        throw e;
      }
    })
  );
});

/* Notificaciones push de verdad: lo que hace que un recordatorio de
   comida/suplemento/química avise aunque la app esté cerrada y el
   teléfono guardado. El Edge Function del lado del servidor manda un
   payload JSON ({title, body, tag}); acá solo se muestra — toda la
   lógica de "a quién y cuándo" ya se resolvió del otro lado. */
self.addEventListener("push", (event) => {
  let data = { title: "FORJA", body: "Tenés algo pendiente." };
  try { if (event.data) data = { ...data, ...event.data.json() }; } catch {}
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag || "forja-push",
      renotify: true,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
    })
  );
});

// Tocar la notificación enfoca (o abre) la app, en vez de dejarla
// abierta como una pestaña muerta aparte.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ("focus" in c) return c.focus(); }
      if (self.clients.openWindow) return self.clients.openWindow("/");
    })
  );
});
