/**
 * Cliente HTTP para comunicarse con el puente Google Apps Script (Drive -> Kaggle API).
 * Usa Content-Type text/plain para evitar solicitudes preflight CORS (OPTIONS)
 * que Apps Script Web Apps no responden.
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'escaner3d_config';

  const DEFAULT_CONFIG = Object.freeze({
    configVersion: 2,
    scriptUrl: '',
    apiToken: '',
    minLaplacianVariance: 100,
    maxOverexposedPct: 15,
    maxUnderexposedPct: 15,
    uploadMaxDim: 2048,
    uploadQuality: 0.85,
  });

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return Object.assign({}, DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      const merged = Object.assign({}, DEFAULT_CONFIG, parsed || {});
      if (parsed && (!parsed.configVersion || Number(parsed.configVersion) < 2)) {
        if (!parsed.uploadMaxDim || Number(parsed.uploadMaxDim) <= 1600) {
          merged.uploadMaxDim = DEFAULT_CONFIG.uploadMaxDim;
        }
        if (!parsed.uploadQuality || Number(parsed.uploadQuality) <= 0.82) {
          merged.uploadQuality = DEFAULT_CONFIG.uploadQuality;
        }
        merged.configVersion = 2;
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        } catch (storageErr) {
          // Ignorar errores de cuota al migrar
        }
      }
      return merged;
    } catch (err) {
      return Object.assign({}, DEFAULT_CONFIG);
    }
  }

  function saveConfig(config) {
    const merged = Object.assign({}, DEFAULT_CONFIG, config || {});
    merged.scriptUrl = String(merged.scriptUrl || '').trim();
    merged.apiToken = String(merged.apiToken || '').trim();
    merged.minLaplacianVariance = Number(merged.minLaplacianVariance) || DEFAULT_CONFIG.minLaplacianVariance;
    merged.maxOverexposedPct = Number(merged.maxOverexposedPct) || DEFAULT_CONFIG.maxOverexposedPct;
    merged.maxUnderexposedPct = Number(merged.maxUnderexposedPct) || DEFAULT_CONFIG.maxUnderexposedPct;
    merged.uploadMaxDim = Number(merged.uploadMaxDim) || DEFAULT_CONFIG.uploadMaxDim;
    merged.uploadQuality = Math.min(0.98, Math.max(0.4, Number(merged.uploadQuality) || DEFAULT_CONFIG.uploadQuality));

    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    return merged;
  }

  function validateScriptUrl(scriptUrl) {
    const trimmed = String(scriptUrl || '').trim();
    if (!trimmed) {
      throw new Error('Configura la URL del Web App de Google Apps Script en Ajustes.');
    }
    if (!/^https:\/\/script\.google\.com\//i.test(trimmed) && !/^https:\/\/script\.googleusercontent\.com\//i.test(trimmed)) {
      throw new Error('La URL debe corresponder a un despliegue de Google Apps Script (https://script.google.com/...).');
    }
    return trimmed;
  }

  async function postToScript(scriptUrl, payload) {
    const url = validateScriptUrl(scriptUrl);

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          // text/plain evita el preflight OPTIONS que rechaza Apps Script
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(payload),
        redirect: 'follow',
      });
    } catch (networkErr) {
      throw new Error('No se pudo conectar con Google Apps Script. Verifica la URL, conexión a internet y permisos de despliegue ("Cualquier persona").');
    }

    if (!response.ok) {
      throw new Error('Error HTTP ' + response.status + ' al comunicarse con Apps Script.');
    }

    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (parseErr) {
      throw new Error('Apps Script no devolvió JSON válido. Revisa que el despliegue esté actualizado y accesible.');
    }

    if (!data || data.ok !== true) {
      const err = new Error((data && data.error) || 'Apps Script devolvió un error desconocido.');
      err.details = data || null;
      throw err;
    }

    return data;
  }

  async function ping(config) {
    const cfg = config || loadConfig();
    return postToScript(cfg.scriptUrl, {
      action: 'ping',
      token: cfg.apiToken || '',
    });
  }

  async function uploadPhoto(config, params) {
    const cfg = config || loadConfig();
    return postToScript(cfg.scriptUrl, {
      action: 'upload_photo',
      token: cfg.apiToken || '',
      productId: params.productId,
      productType: params.productType,
      roundId: params.roundId,
      fileName: params.fileName,
      mimeType: params.mimeType || 'image/jpeg',
      base64: params.base64,
      metrics: params.metrics || null,
      metadata: params.metadata || null,
    });
  }

  async function deletePhoto(config, params) {
    const cfg = config || loadConfig();
    return postToScript(cfg.scriptUrl, {
      action: 'delete_photo',
      token: cfg.apiToken || '',
      fileId: params.fileId,
    });
  }

  async function finalizeProduct(config, params) {
    const cfg = config || loadConfig();
    return postToScript(cfg.scriptUrl, {
      action: 'finalize_product',
      token: cfg.apiToken || '',
      productId: params.productId,
      metadata: params.metadata || {},
    });
  }

  root.ScanUploader = {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    postToScript: postToScript,
    ping: ping,
    uploadPhoto: uploadPhoto,
    deletePhoto: deletePhoto,
    finalizeProduct: finalizeProduct,
  };
})(typeof self !== 'undefined' ? self : this);
