/**
 * Lógica principal de la Web App móvil Escáner 3D · Lienzos Bolivia.
 */
(function () {
  'use strict';

  const MAX_ZIP_BYTES = 45 * 1024 * 1024;
  const AMBER_BYTES = 32 * 1024 * 1024;
  const RED_BYTES = 40 * 1024 * 1024;

  const PRODUCT_PRESETS = {
    wall_frame: {
      label: 'Marco vacío / Cuadro (Pared)',
      showDimensions: true,
      showCanvasOption: true,
      tip: 'Apoya el marco vacío (sin vidrio ni foto) sobre una tela verde o gris mate. NO lo voltees: los bordes en 45° y perfil capturan toda la profundidad.',
      rounds: [
        { id: 'frente', label: 'Frente', target: 15, desc: 'Ronda 1 · Frente perpendicular: toma 15 fotos cubriendo los 4 lados del marco desde el frente con buen solapamiento.' },
        { id: 'angulo_45', label: 'Ángulo 45°', target: 20, desc: 'Ronda 2 · Ángulo de 45°: rodea arriba, abajo y ambos costados para capturar el relieve de la moldura y el bisel interno.' },
        { id: 'bordes', label: 'Bordes', target: 15, desc: 'Ronda 3 · Bordes y perfiles: acércate casi de costado en los 4 lados para reconstruir el grosor real del marco.' },
      ],
    },
    wall_cross: {
      label: 'Cruz de pared',
      showDimensions: true,
      showCanvasOption: false,
      tip: 'NO hace falta fotografiar la parte trasera. Captura bien el relieve frontal y los 4 perfiles manteniendo la luz uniforme.',
      rounds: [
        { id: 'frente', label: 'Frente', target: 12, desc: 'Ronda 1 · Frente: toma 12 fotos frontales recorriendo los brazos y el centro de la cruz.' },
        { id: 'angulo_45', label: 'Ángulo 45°', target: 16, desc: 'Ronda 2 · Ángulo de 45°: rodea arriba, abajo y laterales en 45° para captar el volumen del relieve.' },
        { id: 'bordes', label: 'Bordes', target: 12, desc: 'Ronda 3 · Bordes: fotografía casi de costado todos los cantos y el espesor de la cruz.' },
      ],
    },
    tabletop_360: {
      label: 'Altar / Cruz con base (360°)',
      showDimensions: false,
      showCanvasOption: false,
      tip: 'Rodea el objeto completo (360°) manteniendo luz uniforme y sin mover la pieza durante toda la sesión.',
      rounds: [
        { id: 'nivel_medio', label: '360° Medio', target: 24, desc: 'Ronda 1 · Vuelta 360° nivel medio: gira alrededor de la pieza tomando una foto cada ~15°.' },
        { id: 'angulo_45', label: '360° 45°', target: 20, desc: 'Ronda 2 · Vuelta 360° en 45° superior: eleva el celular a 45° y da la vuelta completa.' },
        { id: 'detalles', label: 'Detalles', target: 12, desc: 'Ronda 3 · Detalles superiores y base: acerca la cámara a la parte alta, uniones y apoyo.' },
      ],
    },
  };

  const state = {
    config: window.ScanUploader.loadConfig(),
    productType: 'wall_frame',
    activeRoundId: 'frente',
    photos: [], // { id, fileId, roundId, fileName, sizeBytes, previewDataUrl, metrics, localOnly, uploadedAt }
    pendingCandidate: null, // Última foto rechazada esperando decisión
    busy: false,
    photoSeq: 1,
  };

  const el = {
    statusPill: document.getElementById('statusPill'),
    statusText: document.getElementById('statusText'),
    openSettingsBtn: document.getElementById('openSettingsBtn'),
    localModeBanner: document.getElementById('localModeBanner'),
    bannerConfigBtn: document.getElementById('bannerConfigBtn'),

    productNameInput: document.getElementById('productNameInput'),
    slugPreview: document.getElementById('slugPreview'),
    newProductBtn: document.getElementById('newProductBtn'),
    productTypeGrid: document.getElementById('productTypeGrid'),
    frameOptionsPanel: document.getElementById('frameOptionsPanel'),
    innerWidthInput: document.getElementById('innerWidthInput'),
    innerHeightInput: document.getElementById('innerHeightInput'),
    closeBackCheckbox: document.getElementById('closeBackCheckbox'),
    canvasPlaneOption: document.getElementById('canvasPlaneOption'),
    canvasPlaneCheckbox: document.getElementById('canvasPlaneCheckbox'),
    tipText: document.getElementById('tipText'),

    totalProgressBadge: document.getElementById('totalProgressBadge'),
    roundTabs: document.getElementById('roundTabs'),
    activeRoundDesc: document.getElementById('activeRoundDesc'),
    zipBudgetText: document.getElementById('zipBudgetText'),
    zipBudgetBar: document.getElementById('zipBudgetBar'),
    zipBudgetWarning: document.getElementById('zipBudgetWarning'),

    cameraInput: document.getElementById('cameraInput'),
    galleryInput: document.getElementById('galleryInput'),
    captureBtn: document.getElementById('captureBtn'),
    galleryBtn: document.getElementById('galleryBtn'),

    processingBox: document.getElementById('processingBox'),
    processingText: document.getElementById('processingText'),

    diagnosticCard: document.getElementById('diagnosticCard'),
    diagThumb: document.getElementById('diagThumb'),
    diagStatusBadge: document.getElementById('diagStatusBadge'),
    diagMeta: document.getElementById('diagMeta'),
    metricLaplacian: document.getElementById('metricLaplacian'),
    metricOver: document.getElementById('metricOver'),
    metricUnder: document.getElementById('metricUnder'),
    diagReasons: document.getElementById('diagReasons'),
    diagActions: document.getElementById('diagActions'),
    forceUploadBtn: document.getElementById('forceUploadBtn'),
    discardDiagBtn: document.getElementById('discardDiagBtn'),

    uploadedSummary: document.getElementById('uploadedSummary'),
    photosGrid: document.getElementById('photosGrid'),

    finalizeBtn: document.getElementById('finalizeBtn'),
    finalizeBtnText: document.getElementById('finalizeBtnText'),

    settingsModal: document.getElementById('settingsModal'),
    closeSettingsBtn: document.getElementById('closeSettingsBtn'),
    cfgScriptUrl: document.getElementById('cfgScriptUrl'),
    cfgApiToken: document.getElementById('cfgApiToken'),
    cfgMinLaplacian: document.getElementById('cfgMinLaplacian'),
    cfgUploadMaxDim: document.getElementById('cfgUploadMaxDim'),
    cfgMaxOver: document.getElementById('cfgMaxOver'),
    cfgMaxUnder: document.getElementById('cfgMaxUnder'),
    cfgUploadQuality: document.getElementById('cfgUploadQuality'),
    testConnectionBtn: document.getElementById('testConnectionBtn'),
    saveSettingsBtn: document.getElementById('saveSettingsBtn'),
    pingResult: document.getElementById('pingResult'),

    resultModal: document.getElementById('resultModal'),
    closeResultBtn: document.getElementById('closeResultBtn'),
    resultBody: document.getElementById('resultBody'),
    startAnotherBtn: document.getElementById('startAnotherBtn'),

    toast: document.getElementById('toast'),
  };

  let toastTimer = null;

  function showToast(message, type) {
    el.toast.textContent = message;
    el.toast.className = 'toast' + (type ? ' toast-' + type : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.add('hidden');
    }, 3400);
  }

  function slugifyProductId(name) {
    const cleaned = String(name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return cleaned || 'Producto_Sin_Nombre';
  }

  function formatMB(bytes) {
    return (bytes / (1024 * 1024)).toFixed(2);
  }

  function getThresholds() {
    return {
      minLaplacianVariance: Number(state.config.minLaplacianVariance) || 100,
      maxOverexposedRatio: (Number(state.config.maxOverexposedPct) || 15) / 100,
      maxUnderexposedRatio: (Number(state.config.maxUnderexposedPct) || 15) / 100,
      uploadMaxDim: Number(state.config.uploadMaxDim) || 1600,
      uploadQuality: Number(state.config.uploadQuality) || 0.82,
    };
  }

  function getPreset() {
    return PRODUCT_PRESETS[state.productType] || PRODUCT_PRESETS.wall_frame;
  }

  function buildMetadata() {
    const productId = slugifyProductId(el.productNameInput.value);
    const preset = getPreset();
    const isFrame = state.productType === 'wall_frame';
    const isWall = state.productType === 'wall_frame' || state.productType === 'wall_cross';

    return {
      productId: productId,
      productName: el.productNameInput.value.trim() || productId,
      productType: state.productType,
      productTypeLabel: preset.label,
      innerWidthCm: preset.showDimensions ? (Number(el.innerWidthInput.value) || null) : null,
      innerHeightCm: preset.showDimensions ? (Number(el.innerHeightInput.value) || null) : null,
      closeBack: isWall ? Boolean(el.closeBackCheckbox.checked) : false,
      addCanvasPlane: isFrame ? Boolean(el.canvasPlaneCheckbox.checked) : false,
      photoCount: state.photos.length,
      capturedAt: new Date().toISOString(),
    };
  }

  function updateConnectionUI(statusLabel, statusClass) {
    el.statusPill.className = 'status-pill ' + statusClass;
    el.statusText.textContent = statusLabel;
    el.localModeBanner.classList.toggle('hidden', Boolean(state.config.scriptUrl));
  }

  function setBusy(isBusy, message) {
    state.busy = isBusy;
    el.processingBox.classList.toggle('hidden', !isBusy);
    if (message) el.processingText.textContent = message;
    el.captureBtn.disabled = isBusy;
    el.galleryBtn.disabled = isBusy;
    updateFinalizeButtonState();
  }

  function updateFinalizeButtonState() {
    const hasPhotos = state.photos.length > 0;
    const hasScript = Boolean(state.config.scriptUrl);
    const totalBytes = getTotalBytes();
    el.finalizeBtn.disabled = state.busy || !hasPhotos || !hasScript || totalBytes > MAX_ZIP_BYTES;
    if (!hasScript && hasPhotos) {
      el.finalizeBtnText.textContent = 'Configura Apps Script para enviar a Kaggle';
    } else if (totalBytes > MAX_ZIP_BYTES) {
      el.finalizeBtnText.textContent = 'Límite de 45 MB superado (elimina fotos)';
    } else {
      el.finalizeBtnText.textContent = 'Finalizar producto y enviar a Kaggle';
    }
  }

  function getTotalBytes() {
    return state.photos.reduce(function (sum, p) {
      return sum + (p.sizeBytes || 0);
    }, 0);
  }

  function renderSlug() {
    el.slugPreview.textContent = 'Escaneos_3D/' + slugifyProductId(el.productNameInput.value);
  }

  function renderProductType() {
    const preset = getPreset();
    const buttons = el.productTypeGrid.querySelectorAll('.preset-card');
    buttons.forEach(function (btn) {
      const isActive = btn.dataset.type === state.productType;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', String(isActive));
    });

    el.frameOptionsPanel.classList.toggle('hidden', !preset.showDimensions);
    el.canvasPlaneOption.classList.toggle('hidden', !preset.showCanvasOption);
    el.tipText.textContent = preset.tip;

    const roundExists = preset.rounds.some(function (r) {
      return r.id === state.activeRoundId;
    });
    if (!roundExists) {
      state.activeRoundId = preset.rounds[0].id;
    }

    renderRounds();
  }

  function countPhotosForRound(roundId) {
    return state.photos.filter(function (p) {
      return p.roundId === roundId;
    }).length;
  }

  function renderRounds() {
    const preset = getPreset();
    let totalTarget = 0;
    el.roundTabs.innerHTML = '';

    preset.rounds.forEach(function (round) {
      totalTarget += round.target;
      const count = countPhotosForRound(round.id);
      const isComplete = count >= round.target;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'round-tab' +
        (round.id === state.activeRoundId ? ' active' : '') +
        (isComplete ? ' complete' : '');
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(round.id === state.activeRoundId));

      const labelSpan = document.createElement('span');
      labelSpan.className = 'round-tab-label';
      labelSpan.textContent = (isComplete ? '✓ ' : '') + round.label;

      const countSpan = document.createElement('span');
      countSpan.className = 'round-tab-count';
      countSpan.textContent = count + ' / ' + round.target;

      btn.appendChild(labelSpan);
      btn.appendChild(countSpan);
      btn.addEventListener('click', function () {
        state.activeRoundId = round.id;
        renderRounds();
      });

      el.roundTabs.appendChild(btn);
    });

    const activeRound = preset.rounds.find(function (r) {
      return r.id === state.activeRoundId;
    }) || preset.rounds[0];

    el.activeRoundDesc.textContent = activeRound.desc;
    el.totalProgressBadge.textContent = state.photos.length + ' / ' + totalTarget + ' fotos';
  }

  function renderBudget() {
    const totalBytes = getTotalBytes();
    const pct = Math.min(100, (totalBytes / MAX_ZIP_BYTES) * 100);
    el.zipBudgetText.textContent = formatMB(totalBytes) + ' / 45.0 MB';
    el.zipBudgetBar.style.width = pct.toFixed(1) + '%';

    el.zipBudgetBar.classList.remove('budget-green', 'budget-amber', 'budget-red');
    if (totalBytes >= RED_BYTES) {
      el.zipBudgetBar.classList.add('budget-red');
      el.zipBudgetWarning.classList.remove('hidden');
      el.zipBudgetWarning.textContent = totalBytes > MAX_ZIP_BYTES
        ? '¡Superaste el límite de 45 MB! Elimina algunas fotos o baja la resolución en Ajustes.'
        : 'Estás muy cerca del límite de 45 MB de Apps Script. Recomendado finalizar pronto.';
    } else if (totalBytes >= AMBER_BYTES) {
      el.zipBudgetBar.classList.add('budget-amber');
      el.zipBudgetWarning.classList.remove('hidden');
      el.zipBudgetWarning.textContent = 'Paquete grande (>32 MB). Vigila el tamaño restante para el .zip.';
    } else {
      el.zipBudgetBar.classList.add('budget-green');
      el.zipBudgetWarning.classList.add('hidden');
    }

    updateFinalizeButtonState();
  }

  function renderPhotosGrid() {
    const preset = getPreset();
    const roundLabelMap = {};
    preset.rounds.forEach(function (r) {
      roundLabelMap[r.id] = r.label;
    });

    if (state.photos.length === 0) {
      el.uploadedSummary.textContent = 'Aún no hay fotos';
      el.photosGrid.innerHTML = '<div class="empty-state">Las fotos aprobadas aparecerán aquí agrupadas por ronda.</div>';
      return;
    }

    const localCount = state.photos.filter(function (p) { return p.localOnly; }).length;
    el.uploadedSummary.textContent = state.photos.length + ' foto' + (state.photos.length === 1 ? '' : 's') +
      (localCount > 0 ? ' (' + localCount + ' en cola local)' : ' en Drive');

    el.photosGrid.innerHTML = '';
    state.photos.forEach(function (photo) {
      const tile = document.createElement('div');
      tile.className = 'photo-tile';

      const img = document.createElement('img');
      img.src = photo.previewDataUrl;
      img.alt = photo.fileName;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'photo-delete-btn';
      delBtn.title = 'Eliminar foto';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', function () {
        handleDeletePhoto(photo);
      });

      const footer = document.createElement('div');
      footer.className = 'photo-tile-footer';

      const tag = document.createElement('span');
      tag.className = 'photo-round-tag';
      tag.textContent = roundLabelMap[photo.roundId] || photo.roundId;

      const size = document.createElement('span');
      if (photo.localOnly) {
        size.className = 'photo-status-local';
        size.textContent = 'Local';
      } else {
        size.textContent = Math.round(photo.sizeBytes / 1024) + ' KB';
      }

      footer.appendChild(tag);
      footer.appendChild(size);

      tile.appendChild(img);
      tile.appendChild(delBtn);
      tile.appendChild(footer);
      el.photosGrid.appendChild(tile);
    });
  }

  function renderDiagnostic(processed, forced) {
    const v = processed.validation;
    const th = getThresholds();
    const isPass = v.passed;

    el.diagnosticCard.classList.remove('hidden', 'diag-pass', 'diag-fail');
    el.diagnosticCard.classList.add(isPass ? 'diag-pass' : 'diag-fail');
    el.diagThumb.src = processed.previewDataUrl;

    if (isPass) {
      el.diagStatusBadge.className = 'badge badge-pass';
      el.diagStatusBadge.textContent = '✓ Aprobada';
    } else if (forced) {
      el.diagStatusBadge.className = 'badge badge-neutral';
      el.diagStatusBadge.textContent = 'Subida manual';
    } else {
      el.diagStatusBadge.className = 'badge badge-fail';
      el.diagStatusBadge.textContent = '✕ Rechazada';
    }

    el.diagMeta.textContent = processed.width + '×' + processed.height + ' · ' + Math.round(processed.sizeBytes / 1024) + ' KB';

    el.metricLaplacian.textContent = 'Nitidez: ' + Math.round(v.laplacianVariance) + ' (mín ' + Math.round(th.minLaplacianVariance) + ')';
    el.metricLaplacian.className = 'metric-pill ' + (v.laplacianVariance >= th.minLaplacianVariance ? 'metric-good' : 'metric-bad');

    const overPct = (v.overexposedRatio * 100).toFixed(1);
    el.metricOver.textContent = 'Brillo: ' + overPct + '%';
    el.metricOver.className = 'metric-pill ' + (v.overexposedRatio <= th.maxOverexposedRatio ? 'metric-good' : 'metric-bad');

    const underPct = (v.underexposedRatio * 100).toFixed(1);
    el.metricUnder.textContent = 'Oscuro: ' + underPct + '%';
    el.metricUnder.className = 'metric-pill ' + (v.underexposedRatio <= th.maxUnderexposedRatio ? 'metric-good' : 'metric-bad');

    if (v.reasons.length > 0) {
      el.diagReasons.innerHTML = '';
      v.reasons.forEach(function (reason) {
        const li = document.createElement('li');
        li.textContent = reason;
        el.diagReasons.appendChild(li);
      });
      el.diagReasons.classList.remove('hidden');
    } else {
      el.diagReasons.classList.add('hidden');
    }

    el.diagActions.classList.toggle('hidden', isPass || forced);
  }

  function maybeAutoAdvanceRound(roundId) {
    const preset = getPreset();
    const idx = preset.rounds.findIndex(function (r) { return r.id === roundId; });
    if (idx < 0 || idx >= preset.rounds.length - 1) return;

    const round = preset.rounds[idx];
    if (countPhotosForRound(roundId) === round.target && state.activeRoundId === roundId) {
      const nextRound = preset.rounds[idx + 1];
      state.activeRoundId = nextRound.id;
      showToast('Ronda "' + round.label + '" completa. Avanzando a "' + nextRound.label + '".', 'success');
    }
  }

  async function uploadOrQueueCandidate(candidate) {
    const productId = slugifyProductId(el.productNameInput.value);
    const seq = String(state.photoSeq++).padStart(3, '0');
    const fileName = candidate.roundId + '_' + seq + '.jpg';

    let fileId = null;
    let localOnly = false;

    if (state.config.scriptUrl) {
      setBusy(true, 'Subiendo ' + fileName + ' a Google Drive...');
      const res = await window.ScanUploader.uploadPhoto(state.config, {
        productId: productId,
        productType: state.productType,
        roundId: candidate.roundId,
        fileName: fileName,
        mimeType: candidate.processed.mimeType,
        base64: candidate.processed.base64,
        metrics: candidate.processed.validation,
        metadata: buildMetadata(),
      });
      fileId = res.fileId || null;
      updateConnectionUI('Conectado', 'status-connected');
    } else {
      localOnly = true;
    }

    state.photos.push({
      id: 'photo_' + Date.now() + '_' + seq,
      fileId: fileId,
      roundId: candidate.roundId,
      fileName: fileName,
      sizeBytes: candidate.processed.sizeBytes,
      previewDataUrl: candidate.processed.previewDataUrl,
      metrics: candidate.processed.validation,
      localOnly: localOnly,
      uploadedAt: new Date().toISOString(),
    });

    maybeAutoAdvanceRound(candidate.roundId);
    renderRounds();
    renderBudget();
    renderPhotosGrid();
  }

  async function handleFilesSelected(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const isBatch = files.length > 1;
    let approvedCount = 0;
    let rejectedCount = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setBusy(true, isBatch
          ? 'Analizando foto ' + (i + 1) + ' de ' + files.length + '...'
          : 'Analizando nitidez y exposición...');

        const processed = await window.ImageValidator.processImageFile(file, getThresholds());
        const candidate = {
          roundId: state.activeRoundId,
          processed: processed,
        };

        renderDiagnostic(processed, false);

        if (processed.validation.passed) {
          state.pendingCandidate = null;
          await uploadOrQueueCandidate(candidate);
          approvedCount++;
          if (!isBatch) {
            showToast(
              state.config.scriptUrl ? 'Foto aprobada y guardada en Drive.' : 'Foto aprobada (en cola local).',
              'success'
            );
          }
        } else {
          state.pendingCandidate = candidate;
          rejectedCount++;
          if (!isBatch) {
            showToast(processed.validation.reasons[0] || 'Foto rechazada.', 'error');
          }
        }
      }

      if (isBatch) {
        showToast(
          'Lote procesado: ' + approvedCount + ' aprobada(s), ' + rejectedCount + ' rechazada(s).',
          rejectedCount > 0 ? 'error' : 'success'
        );
      }
    } catch (err) {
      updateConnectionUI('Error', 'status-error');
      showToast(err.message || 'Error procesando la imagen.', 'error');
    } finally {
      setBusy(false);
      el.cameraInput.value = '';
      el.galleryInput.value = '';
    }
  }

  async function handleForceUpload() {
    if (!state.pendingCandidate || state.busy) return;
    const candidate = state.pendingCandidate;
    state.pendingCandidate = null;

    try {
      await uploadOrQueueCandidate(candidate);
      renderDiagnostic(candidate.processed, true);
      showToast('Foto subida manualmente.', 'success');
    } catch (err) {
      state.pendingCandidate = candidate;
      showToast(err.message || 'No se pudo subir la foto.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeletePhoto(photo) {
    if (state.busy) return;
    try {
      if (photo.fileId && state.config.scriptUrl) {
        setBusy(true, 'Eliminando ' + photo.fileName + ' de Drive...');
        await window.ScanUploader.deletePhoto(state.config, { fileId: photo.fileId });
      }
      state.photos = state.photos.filter(function (p) { return p.id !== photo.id; });
      renderRounds();
      renderBudget();
      renderPhotosGrid();
      showToast('Foto eliminada.', 'success');
    } catch (err) {
      showToast(err.message || 'Error al eliminar la foto.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleFinalizeProduct() {
    if (state.busy || state.photos.length === 0) return;

    const totalBytes = getTotalBytes();
    if (totalBytes > MAX_ZIP_BYTES) {
      showToast('El paquete supera los 45 MB. Elimina algunas fotos antes de finalizar.', 'error');
      return;
    }

    const metadata = buildMetadata();
    try {
      setBusy(true, 'Comprimiendo .zip y subiendo a Kaggle API...');
      const res = await window.ScanUploader.finalizeProduct(state.config, {
        productId: metadata.productId,
        metadata: metadata,
      });

      showResultModal(res);
      showToast('¡Dataset enviado a Kaggle!', 'success');
    } catch (err) {
      showToast(err.message || 'No se pudo finalizar el producto.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function showResultModal(res) {
    el.resultBody.innerHTML = '';

    const kv = document.createElement('div');
    kv.className = 'result-kv';

    const rows = [
      ['Dataset slug', res.datasetSlug || '—'],
      ['Fotos empacadas', String(res.photoCount != null ? res.photoCount : state.photos.length)],
      ['Tamaño del .zip', (res.zipSizeMB != null ? res.zipSizeMB : formatMB(getTotalBytes())) + ' MB'],
      ['Operación', res.isNewDataset ? 'Dataset nuevo creado' : 'Nueva versión publicada'],
    ];

    rows.forEach(function (pair) {
      const row = document.createElement('div');
      row.className = 'result-kv-row';
      const k = document.createElement('span');
      k.style.color = '#94a3b8';
      k.textContent = pair[0];
      const v = document.createElement('strong');
      v.textContent = pair[1];
      row.appendChild(k);
      row.appendChild(v);
      kv.appendChild(row);
    });

    const links = document.createElement('div');
    links.className = 'result-links';

    if (res.kaggleUrl) {
      const a = document.createElement('a');
      a.href = res.kaggleUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'btn btn-success';
      a.textContent = 'Abrir Dataset en Kaggle';
      links.appendChild(a);
    }

    if (res.driveFolderUrl) {
      const a = document.createElement('a');
      a.href = res.driveFolderUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'btn btn-secondary';
      a.textContent = 'Abrir carpeta en Google Drive';
      links.appendChild(a);
    }

    el.resultBody.appendChild(kv);
    el.resultBody.appendChild(links);
    el.resultModal.classList.remove('hidden');
  }

  function resetSession() {
    state.photos = [];
    state.pendingCandidate = null;
    state.photoSeq = 1;
    el.diagnosticCard.classList.add('hidden');
    const preset = getPreset();
    state.activeRoundId = preset.rounds[0].id;
    renderRounds();
    renderBudget();
    renderPhotosGrid();
  }

  function openSettingsModal() {
    const c = state.config;
    el.cfgScriptUrl.value = c.scriptUrl || '';
    el.cfgApiToken.value = c.apiToken || '';
    el.cfgMinLaplacian.value = c.minLaplacianVariance;
    el.cfgUploadMaxDim.value = c.uploadMaxDim;
    el.cfgMaxOver.value = c.maxOverexposedPct;
    el.cfgMaxUnder.value = c.maxUnderexposedPct;
    el.cfgUploadQuality.value = c.uploadQuality;
    el.pingResult.classList.add('hidden');
    el.settingsModal.classList.remove('hidden');
  }

  function readSettingsForm() {
    return {
      scriptUrl: el.cfgScriptUrl.value.trim(),
      apiToken: el.cfgApiToken.value.trim(),
      minLaplacianVariance: Number(el.cfgMinLaplacian.value) || 100,
      uploadMaxDim: Number(el.cfgUploadMaxDim.value) || 1600,
      maxOverexposedPct: Number(el.cfgMaxOver.value) || 15,
      maxUnderexposedPct: Number(el.cfgMaxUnder.value) || 15,
      uploadQuality: Number(el.cfgUploadQuality.value) || 0.82,
    };
  }

  async function handleTestConnection() {
    const draft = readSettingsForm();
    el.pingResult.classList.remove('hidden', 'ping-ok', 'ping-fail');
    el.pingResult.textContent = 'Probando conexión con Apps Script...';
    el.testConnectionBtn.disabled = true;

    try {
      const res = await window.ScanUploader.ping(draft);
      el.pingResult.classList.add('ping-ok');
      el.pingResult.textContent = '✓ Conexión correcta. Drive OK (' + (res.rootFolder || 'Escaneos_3D') + '). ' +
        (res.kaggleConfigured ? 'Credenciales de Kaggle listas.' : 'Faltan credenciales de Kaggle en Code.gs.');
      updateConnectionUI('Conectado', 'status-connected');
    } catch (err) {
      el.pingResult.classList.add('ping-fail');
      el.pingResult.textContent = '✕ ' + (err.message || 'No se pudo conectar.');
      updateConnectionUI('Error', 'status-error');
    } finally {
      el.testConnectionBtn.disabled = false;
    }
  }

  function handleSaveSettings() {
    state.config = window.ScanUploader.saveConfig(readSettingsForm());
    el.settingsModal.classList.add('hidden');
    if (state.config.scriptUrl) {
      updateConnectionUI('Configurado', 'status-connected');
    } else {
      updateConnectionUI('Sin conectar', 'status-unconfigured');
    }
    updateFinalizeButtonState();
    showToast('Ajustes guardados.', 'success');
  }

  function bindEvents() {
    el.productNameInput.addEventListener('input', renderSlug);

    el.productTypeGrid.querySelectorAll('.preset-card').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.productType = btn.dataset.type;
        renderProductType();
      });
    });

    el.newProductBtn.addEventListener('click', function () {
      resetSession();
      showToast('Sesión reiniciada.');
    });

    el.captureBtn.addEventListener('click', function () {
      if (!state.busy) el.cameraInput.click();
    });

    el.galleryBtn.addEventListener('click', function () {
      if (!state.busy) el.galleryInput.click();
    });

    el.cameraInput.addEventListener('change', function (e) {
      handleFilesSelected(e.target.files);
    });

    el.galleryInput.addEventListener('change', function (e) {
      handleFilesSelected(e.target.files);
    });

    el.forceUploadBtn.addEventListener('click', handleForceUpload);

    el.discardDiagBtn.addEventListener('click', function () {
      state.pendingCandidate = null;
      el.diagnosticCard.classList.add('hidden');
      showToast('Foto descartada. Toma otra.');
    });

    el.finalizeBtn.addEventListener('click', handleFinalizeProduct);

    el.statusPill.addEventListener('click', openSettingsModal);
    el.openSettingsBtn.addEventListener('click', openSettingsModal);
    el.bannerConfigBtn.addEventListener('click', openSettingsModal);
    el.closeSettingsBtn.addEventListener('click', function () {
      el.settingsModal.classList.add('hidden');
    });
    el.testConnectionBtn.addEventListener('click', handleTestConnection);
    el.saveSettingsBtn.addEventListener('click', handleSaveSettings);

    el.closeResultBtn.addEventListener('click', function () {
      el.resultModal.classList.add('hidden');
    });
    el.startAnotherBtn.addEventListener('click', function () {
      el.resultModal.classList.add('hidden');
      resetSession();
    });

    el.settingsModal.addEventListener('click', function (e) {
      if (e.target === el.settingsModal) el.settingsModal.classList.add('hidden');
    });
    el.resultModal.addEventListener('click', function (e) {
      if (e.target === el.resultModal) el.resultModal.classList.add('hidden');
    });
  }

  function init() {
    renderSlug();
    renderProductType();
    renderBudget();
    renderPhotosGrid();
    if (state.config.scriptUrl) {
      updateConnectionUI('Configurado', 'status-connected');
    } else {
      updateConnectionUI('Sin conectar', 'status-unconfigured');
    }
    bindEvents();
  }

  init();
})();
