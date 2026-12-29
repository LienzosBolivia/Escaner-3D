'use strict';

const assert = require('assert');
const { analyzeImageData, DEFAULT_THRESHOLDS } = require('../js/validator.js');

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

console.log('✓ Todas las pruebas de js/validator.js pasaron correctamente:');
console.log('  - Nítida:', sharpResult);
console.log('  - Borrosa:', blurResult);
console.log('  - Sobreexpuesta:', overResult);
console.log('  - Subexpuesta:', underResult);
