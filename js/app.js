/**
 * Lógica principal de la Web App móvil Escáner 3D · Lienzos Bolivia.
 */
(function () {
  'use strict';

  const MAX_ZIP_BYTES = 45 * 1024 * 1024;
  const AMBER_BYTES = 32 * 1024 * 1024;
  const RED_BYTES = 40 * 1024 * 1024;

  function buildFrameFrontGuide(idx) {
    const fullGuides = [
      { title: 'Marco COMPLETO (centro)', hint: 'Aléjate hasta ver las 4 esquinas', mode: 'full', zone: 'center' },
      { title: 'Marco COMPLETO (arriba)', hint: 'Desplázate ligeramente hacia arriba', mode: 'full', zone: 'n' },
      { title: 'Marco COMPLETO (abajo)', hint: 'Desplázate ligeramente hacia abajo', mode: 'full', zone: 's' },
      { title: 'Marco COMPLETO (izq.)', hint: 'Desplázate ligeramente a la izquierda', mode: 'full', zone: 'w' },
      { title: 'Marco COMPLETO (der.)', hint: 'Desplázate ligeramente a la derecha', mode: 'full', zone: 'e' },
    ];
    if (idx < 5) return fullGuides[idx];
    const halfGuides = [
      { title: 'Mitad superior (60%)', hint: 'Incluye barra sup. y ambos costados', mode: 'half', zone: 'n' },
      { title: 'Mitad inferior (60%)', hint: 'Incluye barra inf. y ambos costados', mode: 'half', zone: 's' },
      { title: 'Mitad izquierda (60%)', hint: 'Incluye lado izq. y ambas esquinas', mode: 'half', zone: 'w' },
      { title: 'Mitad derecha (60%)', hint: 'Incluye lado der. y ambas esquinas', mode: 'half', zone: 'e' },
    ];
    if (idx < 9) return halfGuides[idx - 5];
    const cornerGuides = [
      { title: 'Esquina sup-izq (NO)', hint: 'Incluye media barra arriba y lado izq.', mode: 'corner', zone: 'nw' },
      { title: 'Esquina sup-der (NE)', hint: 'Incluye media barra arriba y lado der.', mode: 'corner', zone: 'ne' },
      { title: 'Esquina inf-der (SE)', hint: 'Incluye media barra abajo y lado der.', mode: 'corner', zone: 'se' },
      { title: 'Esquina inf-izq (SO)', hint: 'Incluye media barra abajo y lado izq.', mode: 'corner', zone: 'sw' },
    ];
    if (idx < 13) return cornerGuides[idx - 9];
    return idx === 13
      ? { title: 'Moldura central (N-S)', hint: 'Captura relieve y unión superior', mode: 'detail', zone: 'n' }
      : { title: 'Moldura central (E-O)', hint: 'Captura relieve y unión lateral', mode: 'detail', zone: 'e' };
  }

  function buildFrame45Guide(idx) {
    const seq = [
      { title: '45° Sur · Izquierda', hint: 'Desde abajo apuntando al centro', mode: 'angle', zone: 's' },
      { title: '45° Sur · Centro', hint: 'Desde abajo viendo moldura interna', mode: 'angle', zone: 's' },
      { title: '45° Sur · Derecha', hint: 'Desde abajo movido a la derecha', mode: 'angle', zone: 's' },
      { title: '45° Diagonal SE', hint: 'Esquina inf-der a 45°', mode: 'corner', zone: 'se' },
      { title: '45° Sur · Completo', hint: 'Aléjate y ve todo el cuadro a 45°', mode: 'full', zone: 's' },
      { title: '45° Este · Abajo', hint: 'Desde derecha viendo canto inf.', mode: 'angle', zone: 'e' },
      { title: '45° Este · Centro', hint: 'Desde derecha apuntando al centro', mode: 'angle', zone: 'e' },
      { title: '45° Este · Arriba', hint: 'Desde derecha viendo canto sup.', mode: 'angle', zone: 'e' },
      { title: '45° Diagonal NE', hint: 'Esquina sup-der a 45°', mode: 'corner', zone: 'ne' },
      { title: '45° Este · Completo', hint: 'Aléjate y ve todo el cuadro a 45°', mode: 'full', zone: 'e' },
      { title: '45° Norte · Derecha', hint: 'Desde arriba hacia el bisel', mode: 'angle', zone: 'n' },
      { title: '45° Norte · Centro', hint: 'Desde arriba apuntando al centro', mode: 'angle', zone: 'n' },
      { title: '45° Norte · Izquierda', hint: 'Desde arriba movido a la izq.', mode: 'angle', zone: 'n' },
      { title: '45° Diagonal NO', hint: 'Esquina sup-izq a 45°', mode: 'corner', zone: 'nw' },
      { title: '45° Norte · Completo', hint: 'Aléjate y ve todo el cuadro a 45°', mode: 'full', zone: 'n' },
      { title: '45° Oeste · Arriba', hint: 'Desde izquierda viendo lado sup.', mode: 'angle', zone: 'w' },
      { title: '45° Oeste · Centro', hint: 'Desde izquierda apuntando al centro', mode: 'angle', zone: 'w' },
      { title: '45° Oeste · Abajo', hint: 'Desde izquierda viendo lado inf.', mode: 'angle', zone: 'w' },
      { title: '45° Diagonal SO', hint: 'Esquina inf-izq a 45°', mode: 'corner', zone: 'sw' },
      { title: '45° Oeste · Completo', hint: 'Aléjate y ve todo el cuadro a 45°', mode: 'full', zone: 'w' },
    ];
    return seq[idx % seq.length];
  }

  function buildFrameEdgeGuide(idx) {
    const seq = [
      { title: 'Perfil Sur · Izq.', hint: 'Canto inferior con buena luz', mode: 'edge', zone: 's' },
      { title: 'Perfil Sur · Centro', hint: 'Canto inferior nivel bajo', mode: 'edge', zone: 's' },
      { title: 'Perfil Sur · Der.', hint: 'Canto inferior derecho', mode: 'edge', zone: 's' },
      { title: 'Perfil Esquina SE', hint: 'Unión canto inf. y derecho', mode: 'corner', zone: 'se' },
      { title: 'Perfil Este · Abajo', hint: 'Canto derecho tramo bajo', mode: 'edge', zone: 'e' },
      { title: 'Perfil Este · Centro', hint: 'Canto derecho completo', mode: 'edge', zone: 'e' },
      { title: 'Perfil Este · Arriba', hint: 'Canto derecho tramo alto', mode: 'edge', zone: 'e' },
      { title: 'Perfil Esquina NE', hint: 'Unión canto sup. y derecho', mode: 'corner', zone: 'ne' },
      { title: 'Perfil Norte · Der.', hint: 'Canto superior derecho', mode: 'edge', zone: 'n' },
      { title: 'Perfil Norte · Centro', hint: 'Canto superior completo', mode: 'edge', zone: 'n' },
      { title: 'Perfil Norte · Izq.', hint: 'Canto superior izquierdo', mode: 'edge', zone: 'n' },
      { title: 'Perfil Esquina NO', hint: 'Unión canto sup. y izq.', mode: 'corner', zone: 'nw' },
      { title: 'Perfil Oeste · Arriba', hint: 'Canto izquierdo tramo alto', mode: 'edge', zone: 'w' },
      { title: 'Perfil Oeste · Centro', hint: 'Canto izquierdo completo', mode: 'edge', zone: 'w' },
      { title: 'Perfil Oeste · Abajo', hint: 'Canto izquierdo tramo bajo', mode: 'edge', zone: 'w' },
    ];
    return seq[idx % seq.length];
  }

  function buildCrossGuide(roundId, idx) {
    const zones = ['center', 'n', 'e', 's', 'w'];
    if (roundId === 'frente') {
      if (idx < 4) return { title: 'Cruz COMPLETA', hint: 'Encuadra toda la cruz de punta a punta', mode: 'full', zone: 'center' };
      return { title: 'Brazo / Relieve', hint: 'Solapa ~60% con el centro de la cruz', mode: 'half', zone: zones[idx % zones.length] };
    }
    if (roundId === 'angulo_45') {
      const names = { n: 'Norte', e: 'Este', s: 'Sur', w: 'Oeste' };
      const z = ['s', 'e', 'n', 'w'][Math.floor(idx / 4) % 4];
      return { title: '45° lado ' + names[z], hint: 'Rodea manteniendo la cruz completa', mode: 'angle', zone: z };
    }
    const z = ['s', 'e', 'n', 'w'][Math.floor(idx / 3) % 4];
    const names = { n: 'Norte', e: 'Este', s: 'Sur', w: 'Oeste' };
    return { title: 'Canto ' + names[z], hint: 'Captura el grosor lateral con luz pareja', mode: 'edge', zone: z };
  }

  function buildTabletopGuide(roundId, idx) {
    if (roundId === 'nivel_medio') {
      return { title: 'Giro 360° (~' + ((idx * 15) % 360) + '°)', hint: 'Da la vuelta a la pieza cada ~15°', mode: 'ring', zone: 'center' };
    }
    if (roundId === 'angulo_45') {
      return { title: '45° sup. (~' + ((idx * 18) % 360) + '°)', hint: 'Eleva la cámara a 45° y rodea', mode: 'ring', zone: 'center' };
    }
    return { title: 'Detalle ' + (idx + 1), hint: 'Acércate a uniones, base y parte alta', mode: 'detail', zone: 'center' };
  }

  const PRODUCT_PRESETS = {
    wall_frame: {
      label: 'Marco vacío / Cuadro (Pared)',
      showDimensions: true,
      showCanvasOption: true,
      tip: 'Apoya el marco vacío (sin vidrio ni foto) sobre una tela verde o gris mate. Comienza con las 5 vistas COMPLETAS para que el 3D no salga partido.',
      rounds: [
        {
          id: 'frente',
          label: 'Frente',
          target: 15,
          angleRange: { min: 0, max: 18, idealLabel: '0°–18°' },
          desc: 'Ronda 1 · Frente (0°–18°): primeras 5 fotos del marco COMPLETO, luego 4 mitades, 4 esquinas y 2 detalles.',
          getStepGuide: buildFrameFrontGuide,
        },
        {
          id: 'angulo_45',
          label: 'Ángulo 45°',
          target: 20,
          angleRange: { min: 32, max: 55, idealLabel: '32°–55°' },
          desc: 'Ronda 2 · Ángulo 45°: 5 fotos por cada lado (Sur, Este, Norte, Oeste) incluyendo las 4 diagonales de esquina.',
          getStepGuide: buildFrame45Guide,
        },
        {
          id: 'bordes',
          label: 'Bordes',
          target: 15,
          angleRange: { min: 55, max: 82, idealLabel: '55°–82°' },
          desc: 'Ronda 3 · Bordes (55°–82°): rodea los 4 cantos casi de costado con buena iluminación lateral (usa Linterna si hace falta).',
          getStepGuide: buildFrameEdgeGuide,
        },
      ],
    },
    wall_cross: {
      label: 'Cruz de pared',
      showDimensions: true,
      showCanvasOption: false,
      tip: 'NO hace falta fotografiar la parte trasera. Empieza con 4 vistas de la cruz completa y rodea los 4 perfiles con luz uniforme.',
      rounds: [
        {
          id: 'frente',
          label: 'Frente',
          target: 12,
          angleRange: { min: 0, max: 18, idealLabel: '0°–18°' },
          desc: 'Ronda 1 · Frente (0°–18°): 4 vistas completas y 8 de relieve frontal.',
          getStepGuide: function (idx) { return buildCrossGuide('frente', idx); },
        },
        {
          id: 'angulo_45',
          label: 'Ángulo 45°',
          target: 16,
          angleRange: { min: 32, max: 55, idealLabel: '32°–55°' },
          desc: 'Ronda 2 · Ángulo 45°: rodea arriba, abajo y laterales captando el volumen.',
          getStepGuide: function (idx) { return buildCrossGuide('angulo_45', idx); },
        },
        {
          id: 'bordes',
          label: 'Bordes',
          target: 12,
          angleRange: { min: 55, max: 82, idealLabel: '55°–82°' },
          desc: 'Ronda 3 · Bordes (55°–82°): fotografía casi de costado todos los cantos.',
          getStepGuide: function (idx) { return buildCrossGuide('bordes', idx); },
        },
      ],
    },
    tabletop_360: {
      label: 'Altar / Cruz con base (360°)',
      showDimensions: false,
      showCanvasOption: false,
      tip: 'Rodea el objeto completo (360°) manteniendo luz uniforme y sin mover la pieza durante toda la sesión.',
      rounds: [
        {
          id: 'nivel_medio',
          label: '360° Medio',
          target: 24,
          angleRange: { min: 58, max: 86, idealLabel: '58°–86°' },
          desc: 'Ronda 1 · Vuelta 360° nivel medio (58°–86°): una foto cada ~15°.',
          getStepGuide: function (idx) { return buildTabletopGuide('nivel_medio', idx); },
        },
        {
          id: 'angulo_45',
          label: '360° 45°',
          target: 20,
          angleRange: { min: 30, max: 55, idealLabel: '30°–55°' },
          desc: 'Ronda 2 · Vuelta 360° en 45° superior (30°–55°): da la vuelta completa.',
          getStepGuide: function (idx) { return buildTabletopGuide('angulo_45', idx); },
        },
        {
          id: 'detalles',
          label: 'Detalles',
          target: 12,
          angleRange: { min: 20, max: 75, idealLabel: '20°–75°' },
          desc: 'Ronda 3 · Detalles superiores y base: acerca la cámara a uniones y apoyo.',
          getStepGuide: function (idx) { return buildTabletopGuide('detalles', idx); },
        },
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
    uploadQueue: [],
    uploadQueueRunning: false,
    uploadQueueCount: 0,
    liveScanner: null,
    scannerActive: false,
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

    startScannerBtn: document.getElementById('startScannerBtn'),
    liveScannerPanel: document.getElementById('liveScannerPanel'),
    scannerVideo: document.getElementById('scannerVideo'),
    scannerGuideSvg: document.getElementById('scannerGuideSvg'),
    shutterFlash: document.getElementById('shutterFlash'),
    hudStepTitle: document.getElementById('hudStepTitle'),
    hudStepSub: document.getElementById('hudStepSub'),
    torchBtn: document.getElementById('torchBtn'),
    autoCaptureToggle: document.getElementById('autoCaptureToggle'),
    closeScannerBtn: document.getElementById('closeScannerBtn'),
    hudCoachText: document.getElementById('hudCoachText'),
    angleValueText: document.getElementById('angleValueText'),
    angleTargetZone: document.getElementById('angleTargetZone'),
    angleNeedle: document.getElementById('angleNeedle'),
    hudStability: document.getElementById('hudStability'),
    hudAngle: document.getElementById('hudAngle'),
    hudFocus: document.getElementById('hudFocus'),
    hudLight: document.getElementById('hudLight'),
    bgUploadBadge: document.getElementById('bgUploadBadge'),
    liveShutterBtn: document.getElementById('liveShutterBtn'),
    autoHoldRing: document.getElementById('autoHoldRing'),
    scannerRoundCounter: document.getElementById('scannerRoundCounter'),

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
  let audioCtx = null;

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
      uploadMaxDim: Number(state.config.uploadMaxDim) || 2048,
      uploadQuality: Number(state.config.uploadQuality) || 0.85,
    };
  }

  function getPreset() {
    return PRODUCT_PRESETS[state.productType] || PRODUCT_PRESETS.wall_frame;
  }

  function getActiveRound() {
    const preset = getPreset();
    return preset.rounds.find(function (r) {
      return r.id === state.activeRoundId;
    }) || preset.rounds[0];
  }

  function getFrameAspect() {
    const w = Number(el.innerWidthInput.value) || 40;
    const h = Number(el.innerHeightInput.value) || 50;
    return Math.min(2.2, Math.max(0.45, w / h));
  }

  function getActiveStepGuide() {
    const round = getActiveRound();
    const count = countPhotosForRound(round.id);
    const idx = Math.min(count, Math.max(0, round.target - 1));
    if (typeof round.getStepGuide === 'function') {
      return Object.assign(
        { stepNumber: Math.min(count + 1, round.target), target: round.target, count: count },
        round.getStepGuide(idx, getFrameAspect())
      );
    }
    return {
      stepNumber: Math.min(count + 1, round.target),
      target: round.target,
      count: count,
      title: round.label,
      hint: round.desc,
      mode: 'full',
      zone: 'center',
    };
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
    const pendingBg = state.uploadQueueCount > 0;
    el.finalizeBtn.disabled = state.busy || pendingBg || !hasPhotos || !hasScript || totalBytes > MAX_ZIP_BYTES;
    if (pendingBg) {
      el.finalizeBtnText.textContent = 'Subiendo ' + state.uploadQueueCount + ' foto(s) pendientes...';
    } else if (!hasScript && hasPhotos) {
      el.finalizeBtnText.textContent = 'Configura Apps Script para enviar a Kaggle';
    } else if (totalBytes > MAX_ZIP_BYTES) {
      el.finalizeBtnText.textContent = 'Límite de 45 MB superado (elimina fotos)';
    } else {
      el.finalizeBtnText.textContent = 'Finalizar producto y enviar a Kaggle';
    }
    updateBgUploadBadge();
  }

  function updateBgUploadBadge() {
    if (!el.bgUploadBadge) return;
    if (state.uploadQueueCount > 0) {
      el.bgUploadBadge.textContent = 'Subiendo ' + state.uploadQueueCount + '...';
      el.bgUploadBadge.classList.remove('hidden');
    } else {
      el.bgUploadBadge.classList.add('hidden');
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
        if (state.liveScanner) state.liveScanner.resetRepositionLock();
        renderRounds();
      });

      el.roundTabs.appendChild(btn);
    });

    const activeRound = getActiveRound();
    el.activeRoundDesc.textContent = activeRound.desc;
    el.totalProgressBadge.textContent = state.photos.length + ' / ' + totalTarget + ' fotos';
    renderAngleTargetZone();
    renderScannerOverlay(false);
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
      configVersion: 2,
      scriptUrl: el.cfgScriptUrl.value.trim(),
      apiToken: el.cfgApiToken.value.trim(),
      minLaplacianVariance: Number(el.cfgMinLaplacian.value) || 100,
      uploadMaxDim: Number(el.cfgUploadMaxDim.value) || 2048,
      maxOverexposedPct: Number(el.cfgMaxOver.value) || 15,
      maxUnderexposedPct: Number(el.cfgMaxUnder.value) || 15,
      uploadQuality: Number(el.cfgUploadQuality.value) || 0.85,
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

  function playCaptureFeedback(passed) {
    try {
      if (navigator.vibrate) {
        navigator.vibrate(passed ? 45 : [40, 40, 40]);
      }
    } catch (err) {}

    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioCtx) audioCtx = new AudioCtor();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(function () {});
      }
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = passed ? 880 : 280;
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + (passed ? 0.11 : 0.22));
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + (passed ? 0.12 : 0.24));
    } catch (err) {}
  }

  function triggerShutterFlash(ok) {
    if (!el.shutterFlash) return;
    el.shutterFlash.className = 'shutter-flash' + (ok ? '' : ' flash-error');
    // Force reflow to restart animation
    void el.shutterFlash.offsetWidth;
    setTimeout(function () {
      if (el.shutterFlash) el.shutterFlash.classList.add('hidden');
    }, 300);
  }

  function renderAngleTargetZone() {
    if (!el.angleTargetZone) return;
    const round = getActiveRound();
    const ar = round.angleRange || { min: 0, max: 18, idealLabel: '0°–18°' };
    const leftPct = Math.max(0, Math.min(100, (ar.min / 90) * 100));
    const widthPct = Math.max(4, Math.min(100 - leftPct, ((ar.max - ar.min) / 90) * 100));
    el.angleTargetZone.style.left = leftPct.toFixed(1) + '%';
    el.angleTargetZone.style.width = widthPct.toFixed(1) + '%';
  }

  function renderScannerOverlay(isReady) {
    if (!el.scannerGuideSvg) return;
    const guide = getActiveStepGuide();
    const stroke = isReady ? '#10b981' : '#f8fafc';
    const accent = isReady ? '#34d399' : '#60a5fa';
    const dimFill = 'rgba(2, 6, 23, 0.28)';

    el.hudStepTitle.textContent = 'Paso ' + guide.stepNumber + '/' + guide.target;
    el.hudStepSub.textContent = guide.title;
    el.scannerRoundCounter.textContent = guide.count + '/' + guide.target;

    const aspect = getFrameAspect();
    const cx = 200;
    const cy = 148;
    let rw = 210;
    let rh = Math.round(rw / aspect);
    if (rh > 168) {
      rh = 168;
      rw = Math.round(rh * aspect);
    }
    if (rw > 256) {
      rw = 256;
      rh = Math.round(rw / aspect);
    }
    const rx = Math.round(cx - rw / 2);
    const ry = Math.round(cy - rh / 2);
    const borderW = Math.max(14, Math.round(Math.min(rw, rh) * 0.14));

    const parts = [];
    if (state.productType === 'wall_frame') {
      // Marco exterior e interior hueco adaptado a la proporción real del cuadro
      parts.push(
        '<rect x="' + rx + '" y="' + ry + '" width="' + rw + '" height="' + rh + '" rx="4" ' +
        'fill="' + dimFill + '" stroke="' + stroke + '" stroke-width="2.5" stroke-dasharray="' +
        (guide.mode === 'full' ? 'none' : '8 6') + '" opacity="0.92" />'
      );
      parts.push(
        '<rect x="' + (rx + borderW) + '" y="' + (ry + borderW) + '" width="' +
        (rw - borderW * 2) + '" height="' + (rh - borderW * 2) + '" rx="2" ' +
        'fill="none" stroke="' + stroke + '" stroke-width="1.5" stroke-dasharray="5 5" opacity="0.7" />'
      );
    } else if (state.productType === 'wall_cross') {
      const arm = Math.round(Math.min(rw, rh) * 0.24);
      const cw = Math.round(Math.min(rw, rh) * 0.85);
      const d =
        'M ' + (cx - arm / 2) + ' ' + (cy - cw / 2) +
        ' h ' + arm + ' v ' + Math.round(cw * 0.28) +
        ' h ' + Math.round(cw * 0.34) + ' v ' + arm +
        ' h ' + (-Math.round(cw * 0.34)) + ' v ' + Math.round(cw * 0.44) +
        ' h ' + (-arm) + ' v ' + (-Math.round(cw * 0.44)) +
        ' h ' + (-Math.round(cw * 0.34)) + ' v ' + (-arm) +
        ' h ' + Math.round(cw * 0.34) + ' Z';
      parts.push('<path d="' + d + '" fill="' + dimFill + '" stroke="' + stroke + '" stroke-width="2.5" opacity="0.9" />');
    } else {
      parts.push(
        '<ellipse cx="' + cx + '" cy="' + cy + '" rx="92" ry="96" ' +
        'fill="' + dimFill + '" stroke="' + stroke + '" stroke-width="2.5" stroke-dasharray="8 6" opacity="0.9" />'
      );
      parts.push(
        '<ellipse cx="' + cx + '" cy="' + (cy + 78) + '" rx="76" ry="18" ' +
        'fill="none" stroke="' + accent + '" stroke-width="2" opacity="0.8" />'
      );
    }

    // Resaltado de la zona activa del paso (mitad, esquina o lado)
    const zoneRects = {
      n: [rx - 4, ry - 4, rw + 8, Math.round(rh * 0.46)],
      s: [rx - 4, ry + Math.round(rh * 0.54), rw + 8, Math.round(rh * 0.46) + 4],
      w: [rx - 4, ry - 4, Math.round(rw * 0.46), rh + 8],
      e: [rx + Math.round(rw * 0.54), ry - 4, Math.round(rw * 0.46) + 4, rh + 8],
      nw: [rx - 6, ry - 6, Math.round(rw * 0.48), Math.round(rh * 0.48)],
      ne: [rx + Math.round(rw * 0.52), ry - 6, Math.round(rw * 0.48) + 6, Math.round(rh * 0.48)],
      se: [rx + Math.round(rw * 0.52), ry + Math.round(rh * 0.52), Math.round(rw * 0.48) + 6, Math.round(rh * 0.48) + 6],
      sw: [rx - 6, ry + Math.round(rh * 0.52), Math.round(rw * 0.48), Math.round(rh * 0.48) + 6],
    };

    if (guide.mode !== 'full' && zoneRects[guide.zone]) {
      const z = zoneRects[guide.zone];
      parts.push(
        '<rect x="' + z[0] + '" y="' + z[1] + '" width="' + z[2] + '" height="' + z[3] + '" rx="8" ' +
        'fill="rgba(59, 130, 246, 0.16)" stroke="' + accent + '" stroke-width="2.5" />'
      );
    }

    // Mira central sutil
    parts.push('<circle cx="' + cx + '" cy="' + cy + '" r="4" fill="' + accent + '" opacity="0.85" />');
    parts.push('<line x1="' + (cx - 12) + '" y1="' + cy + '" x2="' + (cx - 6) + '" y2="' + cy + '" stroke="' + stroke + '" stroke-width="1.5" />');
    parts.push('<line x1="' + (cx + 6) + '" y1="' + cy + '" x2="' + (cx + 12) + '" y2="' + cy + '" stroke="' + stroke + '" stroke-width="1.5" />');
    parts.push('<line x1="' + cx + '" y1="' + (cy - 12) + '" x2="' + cx + '" y2="' + (cy - 6) + '" stroke="' + stroke + '" stroke-width="1.5" />');
    parts.push('<line x1="' + cx + '" y1="' + (cy + 6) + '" x2="' + cx + '" y2="' + (cy + 12) + '" stroke="' + stroke + '" stroke-width="1.5" />');

    // Sugerencia corta del paso dentro del SVG
    parts.push(
      '<text x="' + cx + '" y="' + Math.min(242, ry + rh + 22) + '" text-anchor="middle" ' +
      'fill="#f8fafc" font-size="12" font-weight="700" ' +
      'style="text-shadow: 0 1px 4px rgba(0,0,0,0.95);">' +
      guide.hint.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</text>'
    );

    el.scannerGuideSvg.innerHTML = parts.join('');
  }

  function setHudPill(node, label, ok, neutral) {
    if (!node) return;
    node.textContent = (ok ? '✓ ' : (neutral ? '' : '• ')) + label;
    node.className = 'hud-pill' + (ok ? ' ok' : (neutral ? '' : ' warn'));
  }

  function handleScannerTelemetry(t) {
    if (!state.scannerActive) return;

    if (el.torchBtn) {
      el.torchBtn.classList.toggle('hidden', !t.torchSupported);
      el.torchBtn.classList.toggle('active', t.torchEnabled);
      el.torchBtn.textContent = t.torchEnabled ? 'Linterna: ON' : 'Linterna';
    }

    el.hudCoachText.textContent = t.coachMessage;
    el.hudCoachText.classList.toggle('ready', t.allReady);

    if (t.tiltDeg != null) {
      const pct = Math.max(0, Math.min(100, (t.tiltDeg / 90) * 100));
      el.angleValueText.textContent = 'Ángulo: ' + Math.round(t.tiltDeg) + '° (meta ' + t.targetAngle.idealLabel + ')';
      el.angleNeedle.style.left = pct.toFixed(1) + '%';
      el.angleNeedle.classList.remove('hidden');
      el.angleNeedle.classList.toggle('in-range', t.angleEval.inRange);
    } else {
      el.angleValueText.textContent = 'Ángulo: sin sensor (meta ' + t.targetAngle.idealLabel + ')';
      el.angleNeedle.classList.add('hidden');
    }

    setHudPill(el.hudStability, 'Estab.', t.checks.stableOk, false);
    setHudPill(el.hudAngle, t.tiltDeg != null ? Math.round(t.tiltDeg) + '°' : 'Ángulo', t.checks.angleOk, !t.angleEval.hasSensor);
    setHudPill(el.hudFocus, 'Enfoque', t.checks.sharpOk, false);
    setHudPill(el.hudLight, 'Luz', t.checks.lightOk, false);

    el.liveShutterBtn.classList.toggle('ready', t.allReady);
    if (el.autoHoldRing) {
      const circumference = 220;
      el.autoHoldRing.style.strokeDashoffset = String((circumference * (1 - t.holdProgress)).toFixed(1));
    }

    renderScannerOverlay(t.allReady);
  }

  function enqueueBackgroundUpload(candidate, photoRecord) {
    if (!state.config.scriptUrl) {
      photoRecord.localOnly = true;
      renderPhotosGrid();
      return;
    }

    state.uploadQueue.push({ candidate: candidate, photoRecord: photoRecord });
    state.uploadQueueCount = state.uploadQueue.length + (state.uploadQueueRunning ? 1 : 0);
    updateFinalizeButtonState();
    drainBackgroundUploadQueue();
  }

  async function drainBackgroundUploadQueue() {
    if (state.uploadQueueRunning) return;
    state.uploadQueueRunning = true;

    while (state.uploadQueue.length > 0) {
      const job = state.uploadQueue.shift();
      state.uploadQueueCount = state.uploadQueue.length + 1;
      updateFinalizeButtonState();

      try {
        const productId = slugifyProductId(el.productNameInput.value);
        const res = await window.ScanUploader.uploadPhoto(state.config, {
          productId: productId,
          productType: state.productType,
          roundId: job.candidate.roundId,
          fileName: job.photoRecord.fileName,
          mimeType: job.candidate.processed.mimeType,
          base64: job.candidate.processed.base64,
          metrics: job.candidate.processed.validation,
          metadata: buildMetadata(),
        });
        job.photoRecord.fileId = res.fileId || null;
        job.photoRecord.localOnly = false;
        updateConnectionUI('Conectado', 'status-connected');
      } catch (err) {
        job.photoRecord.localOnly = true;
        updateConnectionUI('Error', 'status-error');
        showToast('Error subiendo ' + job.photoRecord.fileName + ': ' + (err.message || 'fallo de red'), 'error');
      }
      renderPhotosGrid();
    }

    state.uploadQueueRunning = false;
    state.uploadQueueCount = 0;
    updateFinalizeButtonState();
  }

  async function handleLiveCapture(file) {
    try {
      const processed = await window.ImageValidator.processImageFile(file, getThresholds());
      const candidate = {
        roundId: state.activeRoundId,
        processed: processed,
      };
      renderDiagnostic(processed, false);

      if (!processed.validation.passed) {
        state.pendingCandidate = candidate;
        triggerShutterFlash(false);
        playCaptureFeedback(false);
        showToast(processed.validation.reasons[0] || 'Foto rechazada. Intenta de nuevo.', 'error');
        if (state.liveScanner) state.liveScanner.resetRepositionLock();
        return;
      }

      state.pendingCandidate = null;
      triggerShutterFlash(true);
      playCaptureFeedback(true);

      const seq = String(state.photoSeq++).padStart(3, '0');
      const fileName = candidate.roundId + '_' + seq + '.jpg';
      const photoRecord = {
        id: 'photo_' + Date.now() + '_' + seq,
        fileId: null,
        roundId: candidate.roundId,
        fileName: fileName,
        sizeBytes: processed.sizeBytes,
        previewDataUrl: processed.previewDataUrl,
        metrics: processed.validation,
        localOnly: !state.config.scriptUrl,
        uploadedAt: new Date().toISOString(),
      };

      state.photos.push(photoRecord);
      maybeAutoAdvanceRound(candidate.roundId);
      renderRounds();
      renderBudget();
      renderPhotosGrid();
      enqueueBackgroundUpload(candidate, photoRecord);
    } catch (err) {
      triggerShutterFlash(false);
      showToast(err.message || 'Error analizando la foto capturada.', 'error');
    }
  }

  function ensureLiveScanner() {
    if (state.liveScanner) return state.liveScanner;
    state.liveScanner = window.LiveScanner.createScanner({
      videoEl: el.scannerVideo,
      getThresholds: getThresholds,
      getTargetAngle: function () {
        const round = getActiveRound();
        return round.angleRange || { min: 0, max: 18, idealLabel: '0°–18°' };
      },
      onTelemetry: handleScannerTelemetry,
      onCapture: handleLiveCapture,
      onError: function (err) {
        showToast(err.message || 'Error de cámara en vivo.', 'error');
      },
    });
    return state.liveScanner;
  }

  async function openLiveScanner() {
    const scanner = ensureLiveScanner();
    el.liveScannerPanel.classList.remove('hidden');
    el.startScannerBtn.classList.add('hidden');
    renderAngleTargetZone();
    renderScannerOverlay(false);

    const ok = await scanner.start();
    if (!ok) {
      el.liveScannerPanel.classList.add('hidden');
      el.startScannerBtn.classList.remove('hidden');
      state.scannerActive = false;
      return;
    }

    state.scannerActive = true;
    el.liveScannerPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function closeLiveScanner() {
    state.scannerActive = false;
    if (state.liveScanner) {
      state.liveScanner.stop();
    }
    el.liveScannerPanel.classList.add('hidden');
    el.startScannerBtn.classList.remove('hidden');
    if (el.autoHoldRing) el.autoHoldRing.style.strokeDashoffset = '220';
  }

  function bindEvents() {
    el.productNameInput.addEventListener('input', renderSlug);
    el.innerWidthInput.addEventListener('input', function () { renderScannerOverlay(false); });
    el.innerHeightInput.addEventListener('input', function () { renderScannerOverlay(false); });

    el.productTypeGrid.querySelectorAll('.preset-card').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.productType = btn.dataset.type;
        if (state.liveScanner) state.liveScanner.resetRepositionLock();
        renderProductType();
      });
    });

    el.newProductBtn.addEventListener('click', function () {
      resetSession();
      showToast('Sesión reiniciada.');
    });

    el.startScannerBtn.addEventListener('click', openLiveScanner);
    el.closeScannerBtn.addEventListener('click', closeLiveScanner);

    el.torchBtn.addEventListener('click', async function () {
      if (!state.liveScanner) return;
      const isOn = await state.liveScanner.toggleTorch();
      el.torchBtn.classList.toggle('active', isOn);
      el.torchBtn.textContent = isOn ? 'Linterna: ON' : 'Linterna';
    });

    el.autoCaptureToggle.addEventListener('click', function () {
      if (!state.liveScanner) return;
      const next = !state.liveScanner.getState().autoCaptureEnabled;
      state.liveScanner.setAutoCapture(next);
      el.autoCaptureToggle.classList.toggle('active', next);
      el.autoCaptureToggle.textContent = next ? 'Auto: ON' : 'Auto: OFF';
      showToast(next ? 'Auto-disparo activado.' : 'Auto-disparo desactivado (usa el botón).');
    });

    el.liveShutterBtn.addEventListener('click', function () {
      if (!state.liveScanner || !state.scannerActive) return;
      state.liveScanner.triggerCapture();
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
