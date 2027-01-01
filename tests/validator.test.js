'use strict';

const assert = require('assert');
const {
  analyzeImageData,
  analyzeCenterRoi,
  computeFrameMotion,
  computeTiltFromOrientation,
  computeTiltFromGravity,
  evaluateAngleTarget,
  DEFAULT_THRESHOLDS,
} = require('../js/validator.js');

function createRgbaBuffer(width, height, pixelFn) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const [r, g, b] = pixelFn(x, y);
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

const W = 64;
const H = 64;

// 1. Imagen nítida con alto contraste (patrón tablero de ajedrez) debe aprobar
const sharpBuf = createRgbaBuffer(W, H, (x, y) => {
  const val = (x + y) % 2 === 0 ? 185 : 70;
  return [val, val, val];
});
const sharpResult = analyzeImageData(sharpBuf, W, H, DEFAULT_THRESHOLDS);
assert.strictEqual(sharpResult.passed, true, 'La imagen nítida debe aprobar.');
assert.ok(
  sharpResult.laplacianVariance >= DEFAULT_THRESHOLDS.minLaplacianVariance,
  `La varianza del Laplaciano (${sharpResult.laplacianVariance}) debe superar ${DEFAULT_THRESHOLDS.minLaplacianVariance}.`
);
assert.strictEqual(sharpResult.reasons.length, 0, 'No debe haber motivos de rechazo.');

// 2. Imagen plana/desenfocada debe fallar por desenfoque
const blurBuf = createRgbaBuffer(W, H, () => [128, 128, 128]);
const blurResult = analyzeImageData(blurBuf, W, H, DEFAULT_THRESHOLDS);
assert.strictEqual(blurResult.passed, false, 'La imagen plana/borrosa debe fallar.');
assert.strictEqual(blurResult.laplacianVariance, 0, 'La varianza del Laplaciano de un color sólido debe ser 0.');
assert.ok(
  blurResult.reasons.some((r) => /borrosa/i.test(r)),
  'Debe incluir el motivo de foto borrosa.'
);

// 3. Imagen sobreexpuesta (>15% píxeles blancos) debe fallar por brillo/reflejo quemado
const overBuf = createRgbaBuffer(W, H, (x, y) => {
  if (y < 20) return [255, 255, 255]; // ~31% blanco quemado
  const val = (x + y) % 2 === 0 ? 180 : 75;
  return [val, val, val];
});
const overResult = analyzeImageData(overBuf, W, H, DEFAULT_THRESHOLDS);
assert.strictEqual(overResult.passed, false, 'La imagen sobreexpuesta debe fallar.');
assert.ok(
  overResult.overexposedRatio > DEFAULT_THRESHOLDS.maxOverexposedRatio,
  'overexposedRatio debe superar 0.15.'
);
assert.ok(
  overResult.reasons.some((r) => /brillo|reflejo/i.test(r)),
  'Debe incluir el motivo de exceso de brillo/reflejo.'
);

// 4. Imagen subexpuesta (>15% píxeles negros) debe fallar por oscuridad
const underBuf = createRgbaBuffer(W, H, (x, y) => {
  if (y < 20) return [5, 5, 5]; // ~31% muy oscuro
  const val = (x + y) % 2 === 0 ? 180 : 75;
  return [val, val, val];
});
const underResult = analyzeImageData(underBuf, W, H, DEFAULT_THRESHOLDS);
assert.strictEqual(underResult.passed, false, 'La imagen subexpuesta debe fallar.');
assert.ok(
  underResult.underexposedRatio > DEFAULT_THRESHOLDS.maxUnderexposedRatio,
  'underexposedRatio debe superar 0.15.'
);
assert.ok(
  underResult.reasons.some((r) => /oscura|subexpuesta/i.test(r)),
  'Debe incluir el motivo de foto muy oscura/subexpuesta.'
);

// 5. Inclinación desde DeviceOrientationEvent
assert.ok(Math.abs(computeTiltFromOrientation(0, 0) - 0) < 0.01, '(0,0) debe ser ~0°.');
assert.ok(Math.abs(computeTiltFromOrientation(45, 0) - 45) < 0.01, '(45,0) debe ser ~45°.');
assert.ok(Math.abs(computeTiltFromOrientation(0, -45) - 45) < 0.01, '(0,-45) debe ser ~45°.');
assert.ok(Math.abs(computeTiltFromOrientation(90, 0) - 90) < 0.01, '(90,0) debe ser ~90°.');
assert.strictEqual(computeTiltFromOrientation(null, 0), null, 'Valores nulos deben devolver null.');

// 6. Inclinación desde gravedad (fallback DeviceMotionEvent)
assert.ok(Math.abs(computeTiltFromGravity(0, 0, -9.81) - 0) < 0.1, '(0,0,-9.81) debe ser ~0°.');
assert.ok(Math.abs(computeTiltFromGravity(0, 6.93, -6.93) - 45) < 0.2, '(0,6.93,-6.93) debe ser ~45°.');
assert.ok(Math.abs(computeTiltFromGravity(9.81, 0, 0) - 90) < 0.1, '(9.81,0,0) debe ser ~90°.');
assert.strictEqual(computeTiltFromGravity(0, 0, 0.2), null, 'Gravedad muy baja debe devolver null.');

// 7. Evaluación de rango angular objetivo
const angleOk = evaluateAngleTarget(42, 32, 55);
assert.strictEqual(angleOk.hasSensor, true);
assert.strictEqual(angleOk.inRange, true);
assert.strictEqual(angleOk.direction, 'ok');

const angleFlat = evaluateAngleTarget(18, 32, 55);
assert.strictEqual(angleFlat.inRange, false);
assert.strictEqual(angleFlat.direction, 'tilt_more');
assert.ok(angleFlat.deltaDeg < 0);

const angleSteep = evaluateAngleTarget(70, 32, 55);
assert.strictEqual(angleSteep.inRange, false);
assert.strictEqual(angleSteep.direction, 'level_more');
assert.ok(angleSteep.deltaDeg > 0);

const angleNoSensor = evaluateAngleTarget(null, 32, 55);
assert.strictEqual(angleNoSensor.hasSensor, false);
assert.strictEqual(angleNoSensor.inRange, true);

// 8. Detección de movimiento entre fotogramas
const m1 = computeFrameMotion(sharpBuf, null, W, H);
assert.strictEqual(m1.meanDiff, null, 'Primer fotograma no tiene diferencia previa.');
const m2 = computeFrameMotion(sharpBuf, m1.luma, W, H);
assert.strictEqual(m2.meanDiff, 0, 'Fotogramas idénticos deben dar movimiento 0.');
const shiftedBuf = createRgbaBuffer(W, H, (x, y) => {
  const val = (x + 1 + y) % 2 === 0 ? 185 : 70;
  return [val, val, val];
});
const m3 = computeFrameMotion(shiftedBuf, m1.luma, W, H);
assert.ok(m3.meanDiff > 10, `Fotogramas desplazados deben dar movimiento > 10 (obtenido: ${m3.meanDiff}).`);

// 9. Análisis de región central (ROI): borde blanco quemado no debe rechazar un centro limpio
const framedBuf = createRgbaBuffer(W, H, (x, y) => {
  if (x < 6 || x >= W - 6 || y < 6 || y >= H - 6) return [255, 255, 255];
  const val = (x + y) % 2 === 0 ? 185 : 70;
  return [val, val, val];
});
const roiResult = analyzeCenterRoi(framedBuf, W, H, DEFAULT_THRESHOLDS, 0.14);
assert.strictEqual(roiResult.passed, true, 'El centro limpio debe aprobar pese al borde quemado.');
assert.strictEqual(roiResult.overexposedRatio, 0, 'La ROI central no debe incluir el marco exterior quemado.');

console.log('✓ Todas las pruebas de js/validator.js pasaron correctamente:');
console.log('  - Nítida:', sharpResult);
console.log('  - Borrosa:', blurResult);
console.log('  - Sobreexpuesta:', overResult);
console.log('  - Subexpuesta:', underResult);
console.log('  - Movimiento shift:', m3.meanDiff);
console.log('  - ROI centro:', roiResult);
