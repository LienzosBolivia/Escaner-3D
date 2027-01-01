# Escáner 3D · Lienzos Bolivia

Pipeline completo de fotogrametría para convertir productos reales (marcos vacíos, cruces de pared y altares 360°) en modelos `.glb` optimizados para **Three.js**.

## Arquitectura (Opción B: Empuje automático a Kaggle)

```text
Celular (Web App) ──► Validación local (<canvas>) ──► Google Apps Script ──► Google Drive
   cámara nativa        Laplaciano + Histograma           (Code.gs)          Escaneos_3D/<producto>
                                                               │
                                                Al tocar "Finalizar producto"
                                                               ▼
                                                   .zip (< 45 MB) ──► Kaggle Datasets API v1
                                                                               │
                                                                               ▼
                                                                 Kaggle Notebook (GPU)
                                                                 rembg + COLMAP → .glb
```

## Estructura del repositorio

| Ruta | Descripción |
| :--- | :--- |
| `index.html`, `css/styles.css`, `js/app.js` | Web App móvil en español con Escáner Guiado en Tiempo Real (`getUserMedia` + `ImageCapture`), plantillas SVG de encuadre, guía de cobertura por rondas, cola en segundo plano y barra de presupuesto de 45 MB. |
| `js/scanner.js` | Motor de escáner en vivo: inclinómetro/giroscopio (`0°–90°`), estabilidad óptica, control de linterna y auto-disparo manos libres anti-duplicados. |
| `js/validator.js` | Motor determinista de calidad fotográfica (Laplaciano, histograma de brillos/sombras, movimiento óptico, inclinación y ROI central). |
| `js/uploader.js` | Cliente HTTP hacia Google Apps Script (`Content-Type: text/plain` para evitar preflight CORS) con migración automática a `2048 px` / JPEG `0.85`. |
| `apps-script/Code.gs` | Puente que guarda fotos en Drive, genera `metadata.json`, comprime en `.zip` y publica en Kaggle Datasets API v1. |
| `kaggle/process_scan.py` | Pipeline en Python: extracción de `.zip`, `pycolmap-cuda12` (SfM escena completa + PatchMatch Stereo + máscaras `rembg` en `StereoFusion`), limpieza del plano de mesa en `fused.ply`, suavizado Taubin, alineación automática 3D (PCA + rectángulo mínimo), recorte de ventana interna en marcos vacíos, textura UV fotográfica `2048×2048` multi-vista, `CanvasPlane` / `BackPlane` doble cara y exportación `.glb`. |
| `kaggle/escaner_3d_pipeline.ipynb` | Notebook listo para ejecutar en Kaggle con GPU. |
| `tests/validator.test.js` | Pruebas unitarias de nitidez, exposición, movimiento óptico, inclinación y ROI central. |

---

## 1. Configurar Google Apps Script (`apps-script/Code.gs`)

1. Ve a [script.google.com](https://script.google.com/) y crea un nuevo proyecto llamado **Escaner-3D-Bridge**.
2. Pega el contenido completo de `apps-script/Code.gs`.
3. En la función `setupProperties()`, reemplaza:
   - `KAGGLE_USERNAME`: tu usuario de Kaggle.
   - `KAGGLE_KEY`: tu clave de API (descargable desde **Kaggle → Settings → API → Create New Token**).
   - `API_TOKEN` *(opcional)*: una clave secreta si deseas restringir quién puede subir fotos.
4. Selecciona la función `setupProperties` en el menú superior y presiona **Ejecutar** una sola vez (autoriza permisos de Drive y conexiones externas).
5. Ve a **Implementar → Nueva implementación → Tipo: Aplicación web**:
   - **Ejecutar como:** Yo
   - **Quién tiene acceso:** Cualquier persona
6. Copia la URL `/exec` generada.

---

## 2. Publicar y configurar la Web App móvil

Puedes publicar el repositorio directamente en **GitHub Pages**:
1. En GitHub, ve a **Settings → Pages**.
2. En **Branch**, selecciona `main` y carpeta `/ (root)`. Guarda los cambios.
3. Abre la URL de GitHub Pages en tu celular.
4. Toca el botón de **Ajustes** (ícono de engranaje), pega la URL `/exec` de Apps Script (y el `API_TOKEN` si configuraste uno) y pulsa **Probar conexión → Guardar**.

> **Nota sobre el límite de ~45 MB:** Google Apps Script limita el tamaño del `.zip` enviado en una sola petición. La Web App redimensiona automáticamente cada foto a `2048 px` (calidad JPEG `0.85`) para lograr máxima nitidez dentro del límite de ~45 MB, y muestra una barra de progreso en tiempo real. Si en algún producto necesitas subir más resolución, puedes descargar la carpeta directamente desde Google Drive (`Escaneos_3D/<producto>`).

---

## 3. Consejos prácticos de captura

- **Marcos vacíos / Cuadros (`wall_frame`):**
  - Escanea el marco **sin vidrio ni fotografía**.
  - Apóyalo sobre una superficie lisa de color contrastante (tela verde o gris mate) para que `rembg` recorte limpio el hueco central.
  - **No lo voltees**: el frente, los ángulos de 45° y los bordes casi de perfil capturan todo el relieve y espesor real.
- **Cruces de pared (`wall_cross`):**
  - Tampoco requieren fotos de la parte trasera.
- **Altares o cruces con base (`tabletop_360`):**
  - Rodea la pieza completa (360°) manteniendo la luz uniforme.

---

## 4. Procesar en Kaggle GPU

1. Al pulsar **Finalizar producto y enviar a Kaggle**, la app te mostrará el enlace directo al Dataset creado (ej. `https://www.kaggle.com/datasets/<usuario>/escaner-3d-marco-a1`).
2. Crea un nuevo Notebook en Kaggle o importa `kaggle/escaner_3d_pipeline.ipynb`.
3. En el panel derecho:
   - **Accelerator:** `GPU T4 x2` o `GPU P100`.
   - **Internet:** `On`.
   - **Add Input:** agrega tu Dataset recién creado.
4. Ajusta `INPUT_DIR` al nombre exacto de tu Dataset y ejecuta todas las celdas.
5. Descarga el archivo `<producto>.glb` desde la pestaña **Output**.

---

## 5. Cambiar la imagen dentro de un marco vacío en Three.js

Cuando el producto es `wall_frame` con **Generar plano central (`CanvasPlane`)** activado, el `.glb` incluye un plano rectangular llamado `CanvasPlane` con las dimensiones internas exactas y coordenadas UV `[0, 1] × [0, 1]`.

```javascript
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as THREE from 'three';

const gltfLoader = new GLTFLoader();
const textureLoader = new THREE.TextureLoader();

gltfLoader.load('/modelos/Marco_A1.glb', (gltf) => {
  const model = gltf.scene;
  scene.add(model);

  const canvasPlane = model.getObjectByName('CanvasPlane');
  if (canvasPlane) {
    textureLoader.load('/imagenes/foto_cliente.jpg', (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      canvasPlane.material = new THREE.MeshStandardMaterial({
        map: texture,
        roughness: 0.75,
        metalness: 0.0,
      });
      canvasPlane.material.needsUpdate = true;
    });
  }
});
```

---

## 6. Verificación local

```bash
node --check js/validator.js && node --check js/uploader.js && node --check js/scanner.js && node --check js/app.js
node -e "new (require('vm').Script)(require('fs').readFileSync('apps-script/Code.gs','utf8'), {filename:'apps-script/Code.gs'}); console.log('Code.gs OK')"
node tests/validator.test.js
python3 -m py_compile kaggle/process_scan.py
```
