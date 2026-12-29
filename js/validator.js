/**
 * Motor determinista de validación de calidad fotográfica para fotogrametría.
 * Compatible con navegador (window.ImageValidator) y Node.js (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ImageValidator = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_THRESHOLDS = Object.freeze({
    minLaplacianVariance: 100,
    maxOverexposedRatio: 0.15,
    maxUnderexposedRatio: 0.15,
    analysisMaxDim: 800,
    uploadMaxDim: 1600,
    uploadQuality: 0.82,
    overexposedLevel: 245,
    underexposedLevel: 15,
  });

  /**
   * Analiza un buffer RGBA de imagen para detectar desenfoque (Varianza del Laplaciano)
   * y problemas de exposición/reflejos mediante el histograma de luminancia.
   *
   * @param {Uint8ClampedArray|Uint8Array|number[]} rgbaData Datos RGBA de la imagen.
   * @param {number} width Ancho en píxeles.
   * @param {number} height Alto en píxeles.
   * @param {object} [customThresholds] Umbrales opcionales que sobreescriben los valores por defecto.
   * @returns {object} Resultado con métricas, passed y lista de motivos en español.
   */
  function analyzeImageData(rgbaData, width, height, customThresholds) {
    if (!rgbaData || !Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 3) {
      throw new Error('Se requiere una imagen RGBA válida de al menos 3x3 píxeles.');
    }

    const expectedLength = width * height * 4;
    if (rgbaData.length < expectedLength) {
      throw new Error(
        'El tamaño del buffer RGBA (' + rgbaData.length + ') es menor al esperado (' + expectedLength + ').'
      );
    }

    const thresholds = Object.assign({}, DEFAULT_THRESHOLDS, customThresholds || {});
    const totalPixels = width * height;
    const gray = new Float32Array(totalPixels);
    const histogram = new Uint32Array(256);

    let luminanceSum = 0;

    for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
      const r = rgbaData[p];
      const g = rgbaData[p + 1];
      const b = rgbaData[p + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[i] = lum;
      luminanceSum += lum;

      let bin = Math.round(lum);
      if (bin < 0) bin = 0;
      else if (bin > 255) bin = 255;
      histogram[bin]++;
    }

    let overexposedCount = 0;
    for (let b = thresholds.overexposedLevel; b <= 255; b++) {
      overexposedCount += histogram[b];
    }

    let underexposedCount = 0;
    for (let b = 0; b <= thresholds.underexposedLevel; b++) {
      underexposedCount += histogram[b];
    }

    const overexposedRatio = overexposedCount / totalPixels;
    const underexposedRatio = underexposedCount / totalPixels;
    const meanBrightness = luminanceSum / totalPixels;

    // Kernel discreto Laplaciano 3x3:
    // [ 0,  1,  0 ]
    // [ 1, -4,  1 ]
    // [ 0,  1,  0 ]
    let lapSum = 0;
    let lapSumSq = 0;
    let interiorCount = 0;

    for (let y = 1; y < height - 1; y++) {
      const rowOffset = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = rowOffset + x;
        const lap =
          gray[idx - width] +
          gray[idx + width] +
          gray[idx - 1] +
          gray[idx + 1] -
          4 * gray[idx];

        lapSum += lap;
        lapSumSq += lap * lap;
        interiorCount++;
      }
    }

    const lapMean = interiorCount > 0 ? lapSum / interiorCount : 0;
    let laplacianVariance = interiorCount > 0 ? lapSumSq / interiorCount - lapMean * lapMean : 0;
    if (laplacianVariance < 0) {
      laplacianVariance = 0;
    }

    const reasons = [];

    if (laplacianVariance < thresholds.minLaplacianVariance) {
      reasons.push('Foto borrosa o fuera de foco, repítela.');
    }

    if (overexposedRatio > thresholds.maxOverexposedRatio) {
      const pct = Math.round(thresholds.maxOverexposedRatio * 100);
      reasons.push('Exceso de brillo/reflejo quemado (>' + pct + '%). Ajusta la luz.');
    }

    if (underexposedRatio > thresholds.maxUnderexposedRatio) {
      const pct = Math.round(thresholds.maxUnderexposedRatio * 100);
      reasons.push('Foto muy oscura/subexpuesta (>' + pct + '%). Mejora la iluminación.');
    }

    return {
      passed: reasons.length === 0,
      laplacianVariance: Number(laplacianVariance.toFixed(2)),
      overexposedRatio: Number(overexposedRatio.toFixed(4)),
      underexposedRatio: Number(underexposedRatio.toFixed(4)),
      meanBrightness: Number(meanBrightness.toFixed(2)),
      reasons: reasons,
    };
  }

  function computeScaledSize(srcWidth, srcHeight, maxDim) {
    if (!maxDim || (srcWidth <= maxDim && srcHeight <= maxDim)) {
      return { width: srcWidth, height: srcHeight };
    }
    const scale = maxDim / Math.max(srcWidth, srcHeight);
    return {
      width: Math.max(3, Math.round(srcWidth * scale)),
      height: Math.max(3, Math.round(srcHeight * scale)),
    };
  }

  function loadImageFromFile(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bitmap) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: function () {
            if (typeof bitmap.close === 'function') bitmap.close();
          },
        };
      }).catch(function () {
        return loadWithHtmlImage(file);
      });
    }
    return loadWithHtmlImage(file);
  }

  function loadWithHtmlImage(file) {
    return new Promise(function (resolve, reject) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = function () {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: function () {
            URL.revokeObjectURL(url);
          },
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('No se pudo leer el archivo de imagen.'));
      };
      img.src = url;
    });
  }

  function estimateBase64Bytes(base64) {
    if (!base64) return 0;
    let padding = 0;
    if (base64.endsWith('==')) padding = 2;
    else if (base64.endsWith('=')) padding = 1;
    return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
  }

  /**
   * Procesa un File en el navegador: valida nitidez/exposición sobre un canvas reducido
   * y genera la versión JPEG lista para subir (máx. uploadMaxDim).
   *
   * @param {File} file Archivo de imagen capturado o seleccionado.
   * @param {object} [customThresholds] Umbrales y parámetros de compresión.
   * @returns {Promise<object>} Objeto con validation, base64, mimeType, sizeBytes, width, height, previewDataUrl.
   */
  async function processImageFile(file, customThresholds) {
    if (typeof document === 'undefined') {
      throw new Error('processImageFile solo está disponible en el navegador.');
    }
    if (!file) {
      throw new Error('No se proporcionó ningún archivo de imagen.');
    }

    const thresholds = Object.assign({}, DEFAULT_THRESHOLDS, customThresholds || {});
    const loaded = await loadImageFromFile(file);

    try {
      // 1. Canvas de análisis (rápido y consistente entre cámaras)
      const analysisSize = computeScaledSize(loaded.width, loaded.height, thresholds.analysisMaxDim);
      const analysisCanvas = document.createElement('canvas');
      analysisCanvas.width = analysisSize.width;
      analysisCanvas.height = analysisSize.height;
      const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });
      analysisCtx.drawImage(loaded.source, 0, 0, analysisSize.width, analysisSize.height);
      const imgData = analysisCtx.getImageData(0, 0, analysisSize.width, analysisSize.height);
      const validation = analyzeImageData(imgData.data, analysisSize.width, analysisSize.height, thresholds);

      // 2. Canvas de subida (controla el tamaño final del .zip < 45 MB)
      const uploadSize = computeScaledSize(loaded.width, loaded.height, thresholds.uploadMaxDim);
      const uploadCanvas = document.createElement('canvas');
      uploadCanvas.width = uploadSize.width;
      uploadCanvas.height = uploadSize.height;
      const uploadCtx = uploadCanvas.getContext('2d');
      uploadCtx.drawImage(loaded.source, 0, 0, uploadSize.width, uploadSize.height);

      const mimeType = 'image/jpeg';
      const dataUrl = uploadCanvas.toDataURL(mimeType, thresholds.uploadQuality);
      const commaIdx = dataUrl.indexOf(',');
      const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
      const sizeBytes = estimateBase64Bytes(base64);

      // 3. Miniatura liviana para la UI
      const thumbSize = computeScaledSize(uploadSize.width, uploadSize.height, 360);
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = thumbSize.width;
      thumbCanvas.height = thumbSize.height;
      thumbCanvas.getContext('2d').drawImage(uploadCanvas, 0, 0, thumbSize.width, thumbSize.height);
      const previewDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.72);

      return {
        validation: validation,
        base64: base64,
        mimeType: mimeType,
        sizeBytes: sizeBytes,
        width: uploadSize.width,
        height: uploadSize.height,
        previewDataUrl: previewDataUrl,
      };
    } finally {
      loaded.cleanup();
    }
  }

  return {
    DEFAULT_THRESHOLDS: DEFAULT_THRESHOLDS,
    analyzeImageData: analyzeImageData,
    processImageFile: processImageFile,
  };
});
