# FORJA — guía completa de la app (versión v694)

> **v694** (atleta y coach): deslizar empezando sobre una ficha ya no espera a JavaScript; las fichas no se encogen al empezar a desplazar.
> **v693** (atleta y coach): navegación más fluida: tirar para actualizar ya no redibuja la app, las secciones cambian sin animación de entrada y el clima no usa desenfoque animado.
> **v692** (atleta y coach): el Check-in de «Hoy» se despliega en la misma ficha (Peso en ayunas, Medidas, Recuperación, Fotos posing) y cada fila abre su registro.
> **v691** (atleta y coach): misma separación entre fichas, zoom 94 %, modo Rosado con fondos y bordes neutros (rosa solo como acento) y barra superior sólida.
> **v690** (atleta y coach): «Hoy» de fábrica muestra solo lo de la referencia (entreno, check-in, estado corporal, Resumen con Peso, Pasos, Sueño y Nutrición, y clima); el resto se agrega con «+».
> **v689** (atleta y coach): zoom al 100 %; «Hoy» calcado de la grabación (selector de tema en la cabecera, check-in con 4 trazos, «Estado corporal», «Resumen» con Editar y +, fichas Peso/Pasos/Sueño/Nutrición y clima por horas); arreglos de recorte en pantallas angostas.
> **v688** (atleta y coach): rediseño de «Hoy» y «Configuración» estilo iOS 18: tokens de 3 temas (claro, oscuro, rosado), fichas con anillos, gráficos y «Cumplimiento · 7 días», dock con máscara inferior, selector visual de temas e interruptores que se pueden arrastrar.
> **v687** (rediseño de superficies): fichas sólidas sin tinte con borde de luz de 0,5 px; fichas de datos al estilo Salud (número grande y mini-gráfico, sin anillos); «Personalizar Resumen» con un interruptor por widget; en Configuración, tres temas a un toque e íconos tipo Ajustes; en Entrenar salen la ficha de mesociclo (queda en «•••» → Periodización), los rótulos, los minutos, las fechas de cada día y el contador de series.
>
> **v686** (unilateral en una sola fila por serie con «kg/lado»; las tarjetas del inicio se separan del fondo con un tinte del color de acento y una luz arriba, sin gris ni marco).

> **v685** (calendario del año propio de FORJA, «la colada»: 12 lingoteras que se llenan según los días entrenados —se tocan o se desliza el dedo—, mes compacto debajo con brasas más vivas cuantos más kilos y una veta que une los días seguidos; usa el color de acento).

> **v684** (la serie marcada resalta un poco más: fondo, borde y un brillo suave).

> **v683** (la sesión queda como la maqueta: sin botones de implemento ni ícono de cambio en la tarjeta —están en las opciones del ejercicio, al tocar su miniatura—, sin franjas negras, barra de descanso redonda; las cuentas de Javier pasan al acento rosa).

> **v682** (calendario del año desde 2026 con los 12 meses y días grandes; catálogo propio de alimentos con código de barras (tabla `forja_food`, productos de Open Food Facts de Chile y del mundo, se carga y refresca solo con `pg_cron`); un código desconocido se anota una vez y queda para todos; lectura de códigos verticales; sesión y hoja «Tipo de serie» ajustadas a las medidas de las maquetas).

> **v681** («Guardar en rutina» tras cambiar un ejercicio reemplaza al original).

> **v680** (la app se actualiza sola al volver a ella en cada teléfono; implemento Barra libre / Smith / Máquina / Mancuernas / Polea con pesos separados; ícono para cambiar el ejercicio en la ficha cerrada, con ejercicio manual y series; lo que se agrega en la sesión queda en la rutina; «Editar ejercicio» durante la sesión, con guardar o eliminar de la rutina).

> **v679** (sesión de entrenamiento rediseñada: tarjetas y filas nuevas, hoja «Tipo de serie» en lista con nota y unilateral por mano, acciones al mantener pulsado, descanso flotante; el coach usa la misma hoja). **v678** (cinco años y color verde o azul en el calendario anual; menos texto en Hoy y Panel; escala 86 %; tocar un punto del calendario anual muestra el día y abre su detalle). **v677** (calendario anual de puntos en Hoy y en Actividad; nota desde el tipo de serie; 92 % de escala; barra y avisos de cristal). **v676** (calendario de la v632; fondos y tarjetas sin gris). **v675** (ficha de detalle con anillo, Tendencias, historial compacto, hoja del entreno como lista, ordenar y carpetas en las secciones). **v674** (descanso delgado en la cabecera). **v673** (sobre la v672: escala nativa, barra flotante, letra del sistema). **v672:** la app volvió al código de la v654 a pedido del dueño. Lo descrito para v655–v670 ya no aplica.

Documento autocontenido para que una persona u otra IA entienda **qué hace la app, cómo se navega y cómo se usa**, sin ver el código.

- App: https://rutinajcv.javiercorralv.workers.dev
- Idioma: español. Plataforma: PWA (web instalable en iPhone/Android/computador).
- Qué es: entrenamiento de musculación y culturismo para **atletas** y **coaches**, con nutrición, salud, progreso, mensajes, cobros, comunidad e IA.

---

## 1. Lista de funciones

**Cuenta y acceso**
Página de inicio con demostración · registro guiado paso a paso · inicio de sesión con usuario y clave · cambiar de cuenta · suscripción · historial de accesos y avisos de seguridad · eliminar cuenta · perfiles con acceso (atletas y equipo).

**Inicio (Hoy)**
Entreno del día · tira de la semana y calendario · check-in diario · widgets configurables (agregar, quitar, reordenar, carpetas) · clima · mapa de gimnasios cercanos · nota del coach · último entreno · Ciencia al día · Comunidad.

**Entrenar**
Plan activo y lista de rutinas · mesociclos y periodización (MEV/MAV/MRV, semanas de descarga) · elegir gimnasio · sesión en vivo · entreno libre · registrar sesión pasada · temporizador de descanso · tipos de serie (ver §6) · superseries, triseries y series gigantes · unilaterales · cardio · tempo · RIR · notas, fotos y videos por serie y ejercicio · demostraciones de ejercicios · reemplazar ejercicio · historial por ejercicio · récords · progresión automática · aviso de recuperación baja.

**Creación de rutinas (coach)**
Editor de rutinas, días y ejercicios · creador · borradores · indicaciones · catálogo de unos 1.300 ejercicios · atlas y biblioteca · programas conocidos · plantillas de mesociclo · importar con IA desde texto, foto, PDF o archivo · comparar rutinas o sesiones · exportar rutinas y calendario (.ics) · enviar al reloj.

**Nutrición**
Meta de calorías y macros · fases (definición, mantención, volumen) · ciclado de carbohidratos · comidas · base de alimentos y código de barras · coach IA de nutrición · lectura de fotos o documentos · importar de MyFitnessPal · lista de compras · suplementos.

**Progreso**
Fuerza (1RM estimado, carga, volumen) · volumen total y por grupo muscular · récords · resúmenes semanal y mensual · logros, nivel y retos · historial · peso, pasos, sueño y medidas · fotos (comparar, posing) · análisis de físico con IA · adherencia.

**Salud**
Recuperación, calidad y horas de sueño, esfuerzo, pasos, HRV, pulso en reposo, frecuencia respiratoria, peso · detalle semana/mes/6 meses · **Tendencias** con todos los gráficos y comparación de fechas · analíticas y exámenes de sangre con IA.

**Competencia**
Categorías (Bikini, Wellness, Figure, Women's Physique, Men's Physique, Classic, Bodybuilding Open) · cuenta regresiva · peak week · práctica de posing.

**Coach / negocio**
Panel del equipo · lista de atletas · entrar como atleta · actividad · progresión y propuestas · rankings · análisis de equipo con IA · calendario y reservas · mensajes · cobros y cobro online · leads · equipo y roles.

**Social**
Comunidad: publicaciones, desafíos, personas, perfil.

**Integraciones**
WHOOP · athletedata · Apple Health (por archivo o atajos) · Garmin (app de reloj y archivos) · pulsómetro y báscula Bluetooth · atajos de iPhone · conector MCP para Claude/ChatGPT · IA propia (clave de Gemini, Claude o ChatGPT).

**Ajustes**
Temas claro, oscuro y rosa · unidades kg/lb y cm/in · descanso por defecto · avisos (sonido, vibración, pantalla, notificación, preaviso) · fórmula de 1RM (Epley, Brzycki, Lombardi, O'Conner) · botón flotante de IA · centro de control · guía de términos · recuperar rutinas y alumnos.

---

## 2. Navegación general

### Barra inferior
| Pestaña | Quién la ve | Contenido |
|---|---|---|
| Hoy | Todos | Resumen del día y widgets |
| Entrenar | Todos | Rutinas y sesión (el coach, además, edita) |
| Nutrición | Todos | Plan de comidas y suplementos (el coach, además, edita) |
| Progreso | Todos | Entreno · Cuerpo · Salud |
| Atletas | Solo coach | Resumen · Atletas · Negocio |

### Cabecera
- **FORJA** (izquierda): marca.
- **Píldora de tema**: toca para alternar claro → oscuro → rosa.
- **Globo de mensajes**: chat con el coach o con los atletas.
- **Avatar** (derecha): abre Configuración.
- Ícono de IA flotante (opcional): abre el asistente.

### Gestos
- Deslizar desde el borde: volver.
- Deslizar una hoja hacia abajo o tocar ✕: cerrar.
- Mantener pulsado un widget: modo edición (tiemblan, como en iPhone).
- Deslizar una serie a la izquierda: eliminarla.

---

## 3. Primer uso
1. Abrir el enlace. En iPhone: Compartir → «Añadir a pantalla de inicio».
2. Elegir registrarse o iniciar sesión.
3. El registro pregunta paso a paso datos básicos, unidades, días y objetivo, y propone un programa.
4. Se entra a **Hoy**.

---

## 4. Hoy
- **Cabecera**: fecha, clima y título.
- **Semana**: toca un día para ver su detalle o marcar descanso. Un punto indica entrenado o programado.
- **Entreno de hoy**: rutina, ejercicios, series y duración; **botón redondo ▶** para empezar.
- **Check-in de hoy**: peso, sueño, pasos y sensaciones.
- **Widgets**
  - **Editar**: cada ficha muestra «−» para quitarla. Se reordena **arrastrando** (no hay flechas). Soltar una ficha sobre otra crea una **carpeta**.
  - **Agregar**: interruptores agrupados en Biometría (recuperación, calidad, sueño, esfuerzo, peso, pasos), Rendimiento (volumen, constancia, calorías, días sin entrenar) y Bloques amplios (cumplimiento, macros, accesos rápidos, calendario, clima, series por músculo, tu semana, récords).
  - Tocar una ficha abre solo el detalle de ese indicador.
- **Al final**: nota del coach, último entreno y Explorar (Ciencia al día, Comunidad).

---

## 5. Entrenar (atleta)
- **Elegir gimnasio**: el historial y las marcas se pueden filtrar por sede.
- **Plan activo / Rutinas**: mesociclo en curso, el día que toca y el botón **Empezar**; lista de todos los días.
- **+** y **···**: entreno libre, nueva rutina, importar con IA, programa conocido, historial, ejercicios, temporizador, indicaciones del plan, comparar rutinas.

## 6. Sesión en vivo
**Arriba**: ‹ volver (la sesión sigue en curso, queda como píldora sobre el menú), nombre, tiempo, kg y series hechas, ··· (herramientas) y **Terminar**.

**Cada ejercicio es una tarjeta** plegable. La barra superior de la tarjeta tiene un tramo por serie y se pinta al completarlas. Al abrirla:
- Nombre, demostración, ··· (opciones: reemplazar, mover, superserie, unilateral, quitar, etc.).
- Indicaciones del coach y tempo.
- Cronómetro de descanso, tabla Serie · kg · Repes · RIR · ✓ y **+ Nota**.
- Tabla: **Serie · Anterior · kg · Repes · RIR · ✓**.
  - Tocar el número de serie cambia su tipo; mantener pulsado abre más opciones (nota, foto, unidad, borrar, mover).
  - Tocar kg, repes o RIR abre una rueda de selección.
  - Tocar ✓ marca la serie, la colorea y arranca el descanso.
- **Agregar serie**.

**Barra de descanso**: Descanso · tiempo · −15 s · +15 s · Omitir.

**Tipos de serie**: calentamiento, trabajo, top set, al fallo, back-off, drop set, rest-pause, AMRAP, cluster, VMA (isométrico final), isométrico medio, pre-fatiga, densidad y FST-7.

**Terminar**: guarda la sesión, el volumen, la duración y los récords; permite adjuntar fotos o video.

**Progresión automática**: con historial, cada ejercicio propone peso y repeticiones (doble progresión autorregulada por RIR).

**Recuperación baja**: si los datos de salud lo indican, aparece un botón para bajar la carga un 12 %.

---

## 7. Nutrición
- Pestañas **Comidas** y **Suplementos**.
- Tarjeta superior: calorías consumidas frente a la meta, comidas marcadas, lista de compras y macros.
- Cada comida: marcar como hecha, abrir para ver o editar alimentos, nota.
- Botones superiores: asistente IA, escanear, agregar y ··· (objetivo, ciclado, notas, importar).
- **Coach**: la misma pantalla permite crear comidas, fijar calorías y macros, reparto por comida, ciclado y suplementación del atleta.

---

## 8. Progreso

### 8.1 Entreno
Buscador de ejercicio, gráfico (1RM, carga o volumen; 1M · 3M · 6M · 1A · Todo; por gimnasio) y filas: última sesión, volumen total, récords, resumen semanal y mensual, logros y nivel, historial.

### 8.2 Cuerpo
Peso corporal (mínimo, promedio, máximo), registros de hoy (peso, pasos, sueño), seguimiento físico (check-in, fotos, comparar), culturismo (posing, competencia), medidas, análisis de físico, registros y adherencia.

### 8.3 Salud
- Cuatro fichas: **Recuperación, Calidad, Sueño, Esfuerzo**. Tocar una abre **Último dato** centrado en ese indicador: anillo, fuente y fecha, selector de las cinco métricas, variabilidad FC, pulso en reposo, frecuencia respiratoria y **solo el gráfico del indicador elegido**.
- Tocar ese gráfico: detalle con **Semana / Mes / 6 meses**, promedio, variación, navegación entre periodos, desglose y «Qué es».
- **Tendencias** (tarjeta propia): todos los gráficos juntos.
  - Rango: 7 d, 30 d, 90 d, 6 m, 1 a, o fechas elegidas (calendario).
  - Comparar con: periodo anterior, año pasado u otra fecha de inicio.
  - Cada tarjeta muestra promedio actual, promedio comparado, % de cambio y ambas curvas (continua = actual, punteada = comparado). Tocarla abre su detalle.
- Cumplimiento de comidas de 7 días.
- **Salud & IA**: analítica (biomarcadores), exámenes con IA y Último dato.

---

## 9. Modo coach

### 9.1 Atletas → Resumen (Panel)
Fichas de atletas, entrenaron esta semana, mensajes y cuotas; «Por atender»; lista de atletas.

### 9.2 Atletas → Atletas
- **Actividad**: buscar atleta, ver su adherencia y último entreno. Ícono de pesa = **entrar como atleta** (ves y editas sus pantallas Hoy, Entrenar, Nutrición, Progreso y Salud). Ícono de controles = **gestionar** (rutina, mensajes, permisos).
- **Progresión**: estado de cada uno (progresando, estancado, bajando, inactivo), propuestas de la IA para aprobar o rechazar y análisis de equipo.
- ···: rankings, recuperar alumnos y otras acciones.

### 9.3 Atletas → Negocio
- **Cobros**: cobro automático con tarjeta, ingresos del mes, vencidos, pack y pagos por atleta.
- **Leads**: nuevo, contactado, rutina de prueba, convertido o perdido, con su origen.

### 9.4 Entrenar (edición)
Plan activo y Rutinas (mis rutinas y borradores). Crear, duplicar, renombrar, ordenar días, añadir ejercicios del catálogo, definir series, repeticiones, RIR, descanso, tempo e indicaciones; importar con IA; publicar.

### 9.5 Configuración del coach
Calendario del coach (semana, mes, temporada; reservas y eventos), alumnos, equipo y roles (Head Coach, coach asistente, asistente, nutricionista, doctor, kinesiólogo, quiropráctico, masoterapeuta, solo visualización).

---

## 10. Mensajes, IA y comunidad
- **Mensajes**: conversación coach ↔ atleta, con adjuntos.
- **Asistente IA**: responde sobre rutina, volumen, nutrición y recuperación usando los datos del usuario. Tiene memoria editable y especialistas. En el caso del atleta solo **propone** cambios; el coach los aprueba. No receta ni dosifica sustancias.
- **Ciencia al día**: novedades de investigación con su nivel de evidencia.
- **Comunidad**: inicio, mi gym, desafíos, personas y mi perfil.

---

## 11. Configuración (avatar)

Arriba: tres tarjetas de apariencia (**Claro · B&N, Oscuro, Rosado**) que cambian el tema con un toque.
- **Cuenta**: perfil y suscripción.
- **Entreno**: descanso por defecto, avisos al terminar, fórmula de 1RM.
- **General**: unidades, dispositivos y salud, Mi IA, botón flotante.
- **Ayuda y datos**: guía de términos, atajos de iPhone, centro de control, Coach IA, bandeja de entrada, recuperar rutinas.
- **Cerrar sesión**.

**Dispositivos**: Garmin (código para el reloj), WHOOP, athletedata, pulsómetro y báscula Bluetooth (Chrome o Edge en computador o Android), Salud del iPhone e importación por archivo.

**Atajos de iPhone**: registrar serie completa, repeticiones o peso, crear ejercicio, arrancar descanso y terminar sesión.

---

## 12. Tareas frecuentes
| Quiero… | Camino |
|---|---|
| Entrenar hoy | Hoy → ▶ → gimnasio → marcar ✓ → Terminar |
| Anotar mi peso | Hoy → Check-in de hoy |
| Ver un indicador de salud | Progreso → Salud → tocar la ficha |
| Comparar mi recuperación con el mes pasado | Progreso → Salud → Tendencias → 30 d → Anterior |
| Cambiar el color | Píldora de tema en la cabecera |
| Ordenar la pantalla de inicio | Hoy → Editar → arrastrar |
| Revisar a un atleta (coach) | Atletas → Atletas → pesa |
| Crear una rutina (coach) | Entrenar → + |
| Registrar un pago (coach) | Atletas → Negocio → Cobros |

---

## 13. Datos y arquitectura (resumen para una IA)
- React en un solo archivo (`src/App.jsx`); se compila con `scripts/build.sh`; se publica en Cloudflare Workers al fusionar en `main`.
- Datos en Supabase, tabla clave-valor `forja_kv`: `forja-plan:<id>` (rutinas y nutrición), `forja-history:<id>` (sesiones, peso, sueño, salud, medidas, fotos), `forja-active:<id>` (sesión en curso), `forja-roster`, `forja-library`.
- Pesos guardados siempre en kg.
- Funciones del servidor: acceso, IA, investigación, cobros, WHOOP, athletedata y conector MCP.
- El atleta solo accede a sus datos; el coach accede a los de sus atletas.

## 14. Límites conocidos
- Desde la web, iPhone no permite leer Apple Health en vivo ni vibrar: se usan archivos y atajos.
- Bluetooth no funciona en Safari.
- WHOOP, athletedata, cobros y notificaciones dependen de que estén configurados en el servidor.
