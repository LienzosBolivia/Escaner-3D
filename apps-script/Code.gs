/**
 * Puente Google Apps Script: Web App -> Google Drive -> Kaggle Datasets API v1 (Opción B).
 *
 * Pasos de configuración inicial:
 * 1. Crea un proyecto nuevo en https://script.google.com y pega este código en Code.gs.
 * 2. Reemplaza los valores de ejemplo en setupProperties() y ejecútala UNA sola vez
 *    (o configura las propiedades en Configuración del proyecto -> Propiedades de la secuencia de comandos).
 * 3. Haz clic en Implementar -> Nueva implementación -> Aplicación web.
 *    - Ejecutar como: Yo
 *    - Quién tiene acceso: Cualquier persona
 * 4. Copia la URL /exec generada y pégala en Ajustes dentro de la Web App móvil.
 */

var MAX_ZIP_BYTES = 45 * 1024 * 1024; // Límite aproximado de payload de Apps Script (~45 MB)
var KAGGLE_API_BASE = 'https://www.kaggle.com/api/v1';

/**
 * Ejecuta esta función UNA vez para guardar tus credenciales de forma segura
 * en PropertiesService (no se exponen al cliente web).
 */
function setupProperties() {
  PropertiesService.getScriptProperties().setProperties({
    KAGGLE_USERNAME: 'TU_USUARIO_DE_KAGGLE',
    KAGGLE_KEY: 'TU_API_KEY_DE_KAGGLE',
    ROOT_FOLDER_NAME: 'Escaneos_3D',
    API_TOKEN: '', // Opcional: define una clave secreta para proteger el endpoint
    KAGGLE_DATASET_PREFIX: 'escaner-3d-',
  }, true);
  Logger.log('Propiedades guardadas correctamente.');
}

function getConfig_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  return {
    kaggleUsername: String(props.KAGGLE_USERNAME || '').trim(),
    kaggleKey: String(props.KAGGLE_KEY || '').trim(),
    rootFolderName: String(props.ROOT_FOLDER_NAME || 'Escaneos_3D').trim() || 'Escaneos_3D',
    apiToken: String(props.API_TOKEN || '').trim(),
    datasetPrefix: String(props.KAGGLE_DATASET_PREFIX || 'escaner-3d-').trim(),
  };
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Escaner-3D Bridge',
    timestamp: new Date().toISOString(),
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Solicitud vacía.' });
    }

    var payload = JSON.parse(e.postData.contents);
    var cfg = getConfig_();

    if (cfg.apiToken && String(payload.token || '').trim() !== cfg.apiToken) {
      return jsonResponse_({ ok: false, error: 'Token de seguridad inválido.' });
    }

    var action = String(payload.action || '').trim();
    if (action === 'ping') {
      return handlePing_(cfg);
    }
    if (action === 'upload_photo') {
      return handleUploadPhoto_(cfg, payload);
    }
    if (action === 'delete_photo') {
      return handleDeletePhoto_(payload);
    }
    if (action === 'finalize_product') {
      return handleFinalizeProduct_(cfg, payload);
    }

    return jsonResponse_({ ok: false, error: 'Acción no reconocida: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

function sanitizeFolderName_(name) {
  var cleaned = String(name || '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'Producto_Sin_Nombre';
}

function sanitizeKaggleSlug_(prefix, productId) {
  var raw = String(prefix || 'escaner-3d-') + String(productId || 'producto');
  var slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > 50) {
    slug = slug.slice(0, 50).replace(/-+$/g, '');
  }
  return slug || 'escaner-3d-producto';
}

function getOrCreateFolder_(parent, folderName) {
  var iter = parent.getFoldersByName(folderName);
  if (iter.hasNext()) {
    return iter.next();
  }
  return parent.createFolder(folderName);
}

function getProductFolder_(cfg, productId, createIfMissing) {
  var root = getOrCreateFolder_(DriveApp.getRootFolder(), cfg.rootFolderName);
  var safeName = sanitizeFolderName_(productId);
  var iter = root.getFoldersByName(safeName);
  if (iter.hasNext()) {
    return iter.next();
  }
  if (!createIfMissing) {
    throw new Error('No se encontró la carpeta del producto: ' + cfg.rootFolderName + '/' + safeName);
  }
  return root.createFolder(safeName);
}

function upsertTextFile_(folder, fileName, content, mimeType) {
  var existing = folder.getFilesByName(fileName);
  while (existing.hasNext()) {
    existing.next().setTrashed(true);
  }
  return folder.createFile(fileName, content, mimeType || 'application/json');
}

function handlePing_(cfg) {
  var root = getOrCreateFolder_(DriveApp.getRootFolder(), cfg.rootFolderName);
  var kaggleConfigured = Boolean(
    cfg.kaggleUsername &&
    cfg.kaggleKey &&
    cfg.kaggleUsername.indexOf('TU_USUARIO') === -1 &&
    cfg.kaggleKey.indexOf('TU_API_KEY') === -1
  );

  return jsonResponse_({
    ok: true,
    service: 'Escaner-3D Bridge',
    rootFolder: root.getName(),
    rootFolderUrl: root.getUrl(),
    kaggleConfigured: kaggleConfigured,
    timestamp: new Date().toISOString(),
  });
}

function handleUploadPhoto_(cfg, payload) {
  var productId = sanitizeFolderName_(payload.productId);
  var base64 = String(payload.base64 || '');
  if (!base64) {
    return jsonResponse_({ ok: false, error: 'Falta el contenido base64 de la foto.' });
  }

  var fileName = String(payload.fileName || ('foto_' + Date.now() + '.jpg')).replace(/[^\w.\-]/g, '_');
  var mimeType = String(payload.mimeType || 'image/jpeg');
  var folder = getProductFolder_(cfg, productId, true);

  var bytes = Utilities.base64Decode(base64);
  var blob = Utilities.newBlob(bytes, mimeType, fileName);
  var file = folder.createFile(blob);

  if (payload.metrics) {
    file.setDescription(JSON.stringify({
      roundId: payload.roundId || '',
      metrics: payload.metrics,
    }));
  }

  return jsonResponse_({
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    sizeBytes: file.getSize(),
    folderUrl: folder.getUrl(),
  });
}

function handleDeletePhoto_(payload) {
  var fileId = String(payload.fileId || '').trim();
  if (!fileId) {
    return jsonResponse_({ ok: false, error: 'Falta fileId para eliminar.' });
  }
  var file = DriveApp.getFileById(fileId);
  file.setTrashed(true);
  return jsonResponse_({ ok: true, deletedId: fileId });
}

function isImageFile_(file) {
  var mime = String(file.getMimeType() || '').toLowerCase();
  var name = String(file.getName() || '').toLowerCase();
  if (mime.indexOf('image/') === 0) return true;
  return /\.(jpe?g|png|webp)$/i.test(name);
}

function buildKaggleAuthHeader_(cfg) {
  if (cfg.kaggleKey.indexOf('KGAT_') === 0) {
    return 'Bearer ' + cfg.kaggleKey;
  }
  var creds = cfg.kaggleUsername + ':' + cfg.kaggleKey;
  return 'Basic ' + Utilities.base64Encode(creds);
}

function parseKaggleResponse_(resp) {
  var code = resp.getResponseCode();
  var body = resp.getContentText();
  var json = null;
  try {
    json = JSON.parse(body);
  } catch (parseErr) {
    json = null;
  }

  var error = null;
  if (code < 200 || code >= 300) {
    error = 'HTTP ' + code + ': ' + body;
  } else if (!json) {
    error = 'Respuesta no JSON (HTTP ' + code + '): ' + body.slice(0, 300);
  } else if (json.code && Number(json.code) >= 400) {
    error = 'Kaggle code ' + json.code + ': ' + (json.message || json.error || body);
  } else if (json.error) {
    error = String(json.error);
  } else if (json.status && String(json.status).toLowerCase() !== 'ok') {
    error = 'status=' + json.status + ' (' + (json.message || body) + ')';
  }

  return {
    httpCode: code,
    rawBody: body,
    data: json,
    error: error,
  };
}

function handleFinalizeProduct_(cfg, payload) {
  if (!cfg.kaggleUsername || !cfg.kaggleKey ||
      cfg.kaggleUsername.indexOf('TU_USUARIO') !== -1 ||
      cfg.kaggleKey.indexOf('TU_API_KEY') !== -1) {
    return jsonResponse_({
      ok: false,
      error: 'Faltan KAGGLE_USERNAME o KAGGLE_KEY en las Propiedades de Apps Script. Ejecuta setupProperties().',
    });
  }

  var productId = sanitizeFolderName_(payload.productId);
  var folder = getProductFolder_(cfg, productId, false);
  var driveFolderUrl = folder.getUrl();

  var metadata = payload.metadata || {};
  metadata.productId = productId;
  metadata.finalizedAt = new Date().toISOString();

  var blobs = [];
  var photoCount = 0;
  var filesIter = folder.getFiles();
  while (filesIter.hasNext()) {
    var f = filesIter.next();
    if (f.isTrashed()) continue;
    if (isImageFile_(f)) {
      blobs.push(f.getBlob());
      photoCount++;
    }
  }

  if (photoCount === 0) {
    return jsonResponse_({
      ok: false,
      error: 'La carpeta ' + cfg.rootFolderName + '/' + productId + ' no contiene imágenes.',
      driveFolderUrl: driveFolderUrl,
    });
  }

  metadata.photoCount = photoCount;
  var metaFile = upsertTextFile_(
    folder,
    'metadata.json',
    JSON.stringify(metadata, null, 2),
    'application/json'
  );
  blobs.push(metaFile.getBlob());

  var datasetSlug = sanitizeKaggleSlug_(cfg.datasetPrefix, productId);
  var zipFileName = datasetSlug + '.zip';
  var zipBlob = Utilities.zip(blobs, zipFileName);
  var zipBytes = zipBlob.getBytes();
  var zipSizeMB = (zipBytes.length / (1024 * 1024)).toFixed(2);

  if (zipBytes.length > MAX_ZIP_BYTES) {
    return jsonResponse_({
      ok: false,
      error: 'El ZIP supera el límite de ~45 MB de Apps Script (' + zipSizeMB + ' MB). Reduce la resolución en Ajustes o descarga la carpeta desde Drive.',
      driveFolderUrl: driveFolderUrl,
      zipSizeMB: zipSizeMB,
      photoCount: photoCount,
    });
  }

  var authHeader = buildKaggleAuthHeader_(cfg);

  // 1. Solicitar URL prefirmada de subida de blob en Kaggle API v1
  var blobInitResp = UrlFetchApp.fetch(KAGGLE_API_BASE + '/blobs/upload', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: authHeader },
    payload: JSON.stringify({
      type: 'DATASET',
      name: zipFileName,
      contentLength: zipBytes.length,
      lastModifiedEpochSeconds: Math.floor(Date.now() / 1000),
    }),
    muteHttpExceptions: true,
  });

  var blobInit = parseKaggleResponse_(blobInitResp);
  if (blobInit.error) {
    return jsonResponse_({
      ok: false,
      error: 'Kaggle rechazó la inicialización de subida: ' + blobInit.error,
      driveFolderUrl: driveFolderUrl,
      zipSizeMB: zipSizeMB,
    });
  }

  var createUrl = blobInit.data.createUrl;
  var blobToken = blobInit.data.token;
  if (!createUrl || !blobToken) {
    return jsonResponse_({
      ok: false,
      error: 'Respuesta incompleta de Kaggle /blobs/upload: ' + blobInit.rawBody.slice(0, 300),
      driveFolderUrl: driveFolderUrl,
      zipSizeMB: zipSizeMB,
    });
  }

  // 2. Subir los bytes del ZIP directamente al almacenamiento prefirmado
  var putResp = UrlFetchApp.fetch(createUrl, {
    method: 'put',
    contentType: 'application/octet-stream',
    payload: zipBlob,
    muteHttpExceptions: true,
  });

  if (putResp.getResponseCode() < 200 || putResp.getResponseCode() >= 300) {
    return jsonResponse_({
      ok: false,
      error: 'Falló la carga del ZIP a Kaggle Storage (HTTP ' + putResp.getResponseCode() + '): ' + putResp.getContentText(),
      driveFolderUrl: driveFolderUrl,
      zipSizeMB: zipSizeMB,
    });
  }

  // 3. Verificar si el Dataset ya existe para decidir entre nueva versión o creación
  var viewResp = UrlFetchApp.fetch(
    KAGGLE_API_BASE + '/datasets/view/' + encodeURIComponent(cfg.kaggleUsername) + '/' + encodeURIComponent(datasetSlug),
    {
      method: 'get',
      headers: { Authorization: authHeader },
      muteHttpExceptions: true,
    }
  );

  var viewParsed = parseKaggleResponse_(viewResp);
  var datasetExists = Boolean(
    !viewParsed.error &&
    viewParsed.data &&
    (viewParsed.data.id || viewParsed.data.ref)
  );

  var isNewDataset = !datasetExists;
  var datasetResp;

  if (isNewDataset) {
    var title = 'Escaner 3D - ' + String(metadata.productName || productId).replace(/_/g, ' ');
    if (title.length > 50) title = title.slice(0, 50).trim();

    datasetResp = UrlFetchApp.fetch(KAGGLE_API_BASE + '/datasets/create/new', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: authHeader },
      payload: JSON.stringify({
        title: title,
        slug: datasetSlug,
        ownerSlug: cfg.kaggleUsername,
        licenseName: 'CC0-1.0',
        isPrivate: true,
        files: [{ token: blobToken }],
      }),
      muteHttpExceptions: true,
    });
  } else {
    datasetResp = UrlFetchApp.fetch(
      KAGGLE_API_BASE + '/datasets/create/version/' + encodeURIComponent(cfg.kaggleUsername) + '/' + encodeURIComponent(datasetSlug),
      {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: authHeader },
        payload: JSON.stringify({
          versionNotes: 'Actualización desde Escáner 3D (' + photoCount + ' fotos, ' + metadata.finalizedAt + ')',
          files: [{ token: blobToken }],
          deleteOldVersions: false,
        }),
        muteHttpExceptions: true,
      }
    );
  }

  // 4. Validar respuesta completa (Kaggle devuelve HTTP 200 incluso en errores con code/message/status)
  var dsParsed = parseKaggleResponse_(datasetResp);
  Logger.log('Kaggle dataset response (HTTP ' + dsParsed.httpCode + '): ' + dsParsed.rawBody);

  if (dsParsed.error) {
    return jsonResponse_({
      ok: false,
      error: 'Kaggle rechazó el dataset: ' + dsParsed.error,
      driveFolderUrl: driveFolderUrl,
      zipSizeMB: zipSizeMB,
      kaggleRawResponse: dsParsed.rawBody.slice(0, 500),
    });
  }

  var confirmed = Boolean(
    dsParsed.data &&
    (
      dsParsed.data.url ||
      dsParsed.data.ref ||
      String(dsParsed.data.status || '').toLowerCase() === 'ok'
    )
  );
  if (!confirmed) {
    return jsonResponse_({
      ok: false,
      error: 'Kaggle no confirmó la creación del dataset.',
      driveFolderUrl: driveFolderUrl,
      zipSizeMB: zipSizeMB,
      kaggleRawResponse: dsParsed.rawBody.slice(0, 500),
    });
  }

  var kaggleUrl = dsParsed.data.url ||
    ('https://www.kaggle.com/datasets/' + cfg.kaggleUsername + '/' + datasetSlug);

  return jsonResponse_({
    ok: true,
    kaggleUrl: kaggleUrl,
    kaggleRef: dsParsed.data.ref || '',
    kaggleStatus: dsParsed.data.status || '',
    driveFolderUrl: driveFolderUrl,
    datasetSlug: datasetSlug,
    zipSizeMB: zipSizeMB,
    photoCount: photoCount,
    isNewDataset: isNewDataset,
  });
}

/**
 * Reenvía a Kaggle cualquier producto ya guardado en Google Drive (Escaneos_3D/<productId>)
 * sin necesidad de volver a tomar las fotos. Muestra el JSON exacto en el Registro de ejecución.
 */
function reenviarProductoDesdeDrive(productId) {
  var cfg = getConfig_();
  var safeId = sanitizeFolderName_(productId);
  var folder = getProductFolder_(cfg, safeId, false);
  var existingMetadata = {};
  var metaIter = folder.getFilesByName('metadata.json');
  if (metaIter.hasNext()) {
    try {
      existingMetadata = JSON.parse(metaIter.next().getBlob().getDataAsString('UTF-8'));
    } catch (err) {
      existingMetadata = {};
    }
  }
  if (!existingMetadata.productName) {
    existingMetadata.productName = safeId.replace(/_/g, ' ');
  }
  var result = handleFinalizeProduct_(cfg, {
    productId: safeId,
    metadata: existingMetadata,
  });
  var content = result.getContent();
  Logger.log(content);
  return content;
}

/**
 * Atajo para reenviar las fotos ya guardadas de Marco_A1 desde Drive a Kaggle.
 * Selecciónala en el menú superior del editor de Apps Script y presiona "Ejecutar".
 */
function reenviarMarcoA1DesdeDrive() {
  return reenviarProductoDesdeDrive('Marco_A1');
}
