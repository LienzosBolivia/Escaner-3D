/**
 * Motor del Escáner 3D Guiado en Tiempo Real (window.LiveScanner).
 * Combina cámara en vivo (getUserMedia + ImageCapture), sensores de inclinación
 * y giroscopio, análisis óptico de estabilidad/enfoque/luz en el centro (ROI)
 * y disparo automático manos libres con bloqueo anti-duplicados.
 */
(function (root) {
  'use strict';

  const ANALYSIS_W = 240;
  const ANALYSIS_H = 180;
  const ANALYSIS_INTERVAL_MS = 180;
  const HOLD_TARGET_MS = 650;
  const REPOSITION_MIN_WAIT_MS = 1400;
  const OPTICAL_STABLE_THRESHOLD = 4.8;
  const OPTICAL_MOVE_RESET_THRESHOLD = 7.5;
  const GYRO_STABLE_THRESHOLD = 14;
  const TILT_MOVE_RESET_DEG = 6;
  const HEADING_MOVE_RESET_DEG = 8;
  const MIN_BRIGHTNESS_LIVE = 42;

  function circularAngleDiff(a, b) {
    if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return 0;
    let d = Math.abs(a - b) % 360;
    if (d > 180) d = 360 - d;
    return d;
  }

  function ema(prev, next, alpha) {
    if (next == null || !Number.isFinite(next)) return prev;
    if (prev == null || !Number.isFinite(prev)) return next;
    return prev + alpha * (next - prev);
  }

  function createScanner(options) {
    const opts = options || {};
    const videoEl = opts.videoEl;
    const onTelemetry = typeof opts.onTelemetry === 'function' ? opts.onTelemetry : function () {};
    const onCapture = typeof opts.onCapture === 'function' ? opts.onCapture : function () {};
    const onError = typeof opts.onError === 'function' ? opts.onError : function () {};
    const getThresholds = typeof opts.getThresholds === 'function'
      ? opts.getThresholds
      : function () { return root.ImageValidator.DEFAULT_THRESHOLDS; };
    const getTargetAngle = typeof opts.getTargetAngle === 'function'
      ? opts.getTargetAngle
      : function () { return { min: 0, max: 18, idealLabel: '0°–18°' }; };

    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = ANALYSIS_W;
    analysisCanvas.height = ANALYSIS_H;
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });

    let stream = null;
    let videoTrack = null;
    let imageCapture = null;
    let loopTimer = null;
    let active = false;
    let capturing = false;
    let torchSupported = false;
    let torchEnabled = false;
    let autoCaptureEnabled = true;

    let prevLuma = null;
    let tiltDeg = null;
    let lastOrientationAt = 0;
    let compassHeading = null;
    let gyroSpeed = null;
    let holdStartMs = null;

    let needsReposition = false;
    let lastShotAtMs = 0;
    let lastShotTilt = null;
    let lastShotHeading = null;

    function handleOrientation(evt) {
      const nextTilt = root.ImageValidator.computeTiltFromOrientation(evt.beta, evt.gamma);
      if (nextTilt != null) {
        tiltDeg = ema(tiltDeg, nextTilt, 0.25);
        lastOrientationAt = Date.now();
      }
      if (evt.alpha != null && Number.isFinite(evt.alpha)) {
        // Suavizado circular para evitar saltos en 0°/360°
        if (compassHeading == null) {
          compassHeading = evt.alpha;
        } else {
          let delta = evt.alpha - compassHeading;
          if (delta > 180) delta -= 360;
          if (delta < -180) delta += 360;
          compassHeading = (compassHeading + delta * 0.25 + 360) % 360;
        }
      }
    }

    function handleMotion(evt) {
      const now = Date.now();
      // Fallback por gravedad si deviceorientation no reporta valores recientes
      if (now - lastOrientationAt > 600 && evt.accelerationIncludingGravity) {
        const g = evt.accelerationIncludingGravity;
        const gTilt = root.ImageValidator.computeTiltFromGravity(g.x, g.y, g.z);
        if (gTilt != null) {
          tiltDeg = ema(tiltDeg, gTilt, 0.22);
        }
      }

      if (evt.rotationRate) {
        const ra = Number(evt.rotationRate.alpha) || 0;
        const rb = Number(evt.rotationRate.beta) || 0;
        const rg = Number(evt.rotationRate.gamma) || 0;
        const speed = Math.hypot(ra, rb, rg);
        gyroSpeed = ema(gyroSpeed, speed, 0.3);
      } else if (evt.acceleration) {
        const ax = Number(evt.acceleration.x) || 0;
        const ay = Number(evt.acceleration.y) || 0;
        const az = Number(evt.acceleration.z) || 0;
        // Equivalente aproximado para detectar sacudidas bruscas
        const linMag = Math.hypot(ax, ay, az) * 8;
        gyroSpeed = ema(gyroSpeed, linMag, 0.3);
      }
    }

    async function requestSensorPermissions() {
      try {
        if (
          typeof DeviceOrientationEvent !== 'undefined' &&
          typeof DeviceOrientationEvent.requestPermission === 'function'
        ) {
          await DeviceOrientationEvent.requestPermission().catch(function () {});
        }
        if (
          typeof DeviceMotionEvent !== 'undefined' &&
          typeof DeviceMotionEvent.requestPermission === 'function'
        ) {
          await DeviceMotionEvent.requestPermission().catch(function () {});
        }
      } catch (err) {
        // Algunos navegadores bloquean sensores en modo privado; continuamos con análisis óptico
      }
    }

    function attachSensors() {
      window.addEventListener('deviceorientation', handleOrientation, true);
      window.addEventListener('devicemotion', handleMotion, true);
    }

    function detachSensors() {
      window.removeEventListener('deviceorientation', handleOrientation, true);
      window.removeEventListener('devicemotion', handleMotion, true);
    }

    async function applyAdvancedCameraConstraints(track) {
      if (!track || typeof track.getCapabilities !== 'function' || typeof track.applyConstraints !== 'function') {
        return;
      }
      try {
        const caps = track.getCapabilities() || {};
        torchSupported = Boolean(caps.torch);

        const adv = {};
        if (Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') >= 0) {
          adv.focusMode = 'continuous';
        }
        if (Array.isArray(caps.exposureMode) && caps.exposureMode.indexOf('continuous') >= 0) {
          adv.exposureMode = 'continuous';
        }
        if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.indexOf('continuous') >= 0) {
          adv.whiteBalanceMode = 'continuous';
        }
        if (Object.keys(adv).length > 0) {
          await track.applyConstraints({ advanced: [adv] });
        }
      } catch (err) {
        // Ignorar restricciones avanzadas no soportadas por el dispositivo
      }
    }

    function handleVisibilityChange() {
      if (document.hidden && active) {
        stop();
      }
    }

    async function start() {
      if (active) return true;
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        const err = new Error('Tu navegador no soporta cámara en vivo. Usa "Cámara nativa".');
        onError(err);
        return false;
      }

      await requestSensorPermissions();

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 3840 },
            height: { ideal: 2160 },
          },
        });
      } catch (err) {
        onError(new Error('No se pudo abrir la cámara en vivo (' + (err.message || err.name) + '). Revisa permisos o usa "Cámara nativa".'));
        return false;
      }

      videoTrack = stream.getVideoTracks()[0] || null;
      torchSupported = false;
      torchEnabled = false;
      await applyAdvancedCameraConstraints(videoTrack);

      if (typeof ImageCapture === 'function' && videoTrack) {
        try {
          imageCapture = new ImageCapture(videoTrack);
        } catch (err) {
          imageCapture = null;
        }
      } else {
        imageCapture = null;
      }

      videoEl.srcObject = stream;
      videoEl.setAttribute('playsinline', 'true');
      videoEl.muted = true;
      await videoEl.play().catch(function () {});

      prevLuma = null;
      tiltDeg = null;
      compassHeading = null;
      gyroSpeed = null;
      holdStartMs = null;
      needsReposition = false;
      active = true;

      attachSensors();
      document.addEventListener('visibilitychange', handleVisibilityChange);
      loopTimer = setInterval(analyzeTick, ANALYSIS_INTERVAL_MS);
      return true;
    }

    function stop() {
      active = false;
      capturing = false;
      holdStartMs = null;
      needsReposition = false;

      if (loopTimer) {
        clearInterval(loopTimer);
        loopTimer = null;
      }

      detachSensors();
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      if (stream) {
        stream.getTracks().forEach(function (t) {
          try { t.stop(); } catch (err) {}
        });
        stream = null;
      }
      videoTrack = null;
      imageCapture = null;
      torchEnabled = false;
      torchSupported = false;
      if (videoEl) {
        videoEl.srcObject = null;
      }
    }

    async function toggleTorch() {
      if (!videoTrack || !torchSupported || typeof videoTrack.applyConstraints !== 'function') {
        return false;
      }
      const next = !torchEnabled;
      try {
        await videoTrack.applyConstraints({ advanced: [{ torch: next }] });
        torchEnabled = next;
      } catch (err) {
        // Mantener estado previo si falla
      }
      return torchEnabled;
    }

    function setAutoCapture(enabled) {
      autoCaptureEnabled = Boolean(enabled);
      holdStartMs = null;
    }

    function resetRepositionLock() {
      needsReposition = false;
      holdStartMs = null;
    }

    async function capturePhotoBlob() {
      if (!active || !videoEl) {
        throw new Error('La cámara en vivo no está activa.');
      }

      // 1. Priorizar ImageCapture.takePhoto() para obtener máxima resolución real del sensor
      if (imageCapture && typeof imageCapture.takePhoto === 'function') {
        try {
          const blob = await imageCapture.takePhoto();
          if (blob && blob.size > 0) {
            return blob;
          }
        } catch (err) {
          // Caer limpiamente al fotograma completo del video
        }
      }

      // 2. Fallback: fotograma de resolución completa desde <video>
      const vw = videoEl.videoWidth || 1280;
      const vh = videoEl.videoHeight || 960;
      const capCanvas = document.createElement('canvas');
      capCanvas.width = vw;
      capCanvas.height = vh;
      capCanvas.getContext('2d').drawImage(videoEl, 0, 0, vw, vh);

      return new Promise(function (resolve, reject) {
        capCanvas.toBlob(
          function (blob) {
            if (blob) resolve(blob);
            else reject(new Error('No se pudo capturar el fotograma de la cámara.'));
          },
          'image/jpeg',
          0.95
        );
      });
    }

    async function triggerCapture(source) {
      if (!active || capturing) return null;
      capturing = true;
      holdStartMs = null;

      try {
        const blob = await capturePhotoBlob();
        const fileName = 'live_' + Date.now() + '.jpg';
        const file = new File([blob], fileName, { type: blob.type || 'image/jpeg' });

        lastShotAtMs = Date.now();
        lastShotTilt = tiltDeg;
        lastShotHeading = compassHeading;
        needsReposition = source === 'auto';

        await onCapture(file, {
          source: source || 'manual',
          tiltDeg: tiltDeg,
          headingDeg: compassHeading,
        });
        return file;
      } catch (err) {
        onError(err);
        return null;
      } finally {
        capturing = false;
      }
    }

    function pickCoachMessage(checks, angleEval, roiResult, targetAngle, waitingMove) {
      if (waitingMove) {
        return '✓ Capturada · Muévete al siguiente ángulo o lado';
      }
      if (!checks.stableOk) {
        return 'Mantén firme el celular sin moverlo...';
      }
      if (!checks.angleOk && angleEval.hasSensor) {
        const currentStr = tiltDeg != null ? Math.round(tiltDeg) + '°' : '—';
        if (angleEval.direction === 'tilt_more') {
          return 'Inclina más el celular (' + currentStr + ' → ' + targetAngle.idealLabel + ')';
        }
        return 'Pon más horizontal el celular (' + currentStr + ' → ' + targetAngle.idealLabel + ')';
      }
      if (!checks.lightOk) {
        if (roiResult.overexposedRatio > (getThresholds().maxOverexposedRatio || 0.15)) {
          return 'Mucho brillo/reflejo · Evita reflejo directo';
        }
        return 'Muy oscuro · Acerca luz o activa Linterna';
      }
      if (!checks.sharpOk) {
        return 'Enfocando... Aléjate un poco o espera nitidez';
      }
      return autoCaptureEnabled
        ? '✓ Plano óptimo · Mantén quieto para capturar'
        : '✓ Plano óptimo · Listo para capturar';
    }

    function analyzeTick() {
      if (!active || !videoEl || videoEl.readyState < 2) return;
      const now = Date.now();

      analysisCtx.drawImage(videoEl, 0, 0, ANALYSIS_W, ANALYSIS_H);
      const frame = analysisCtx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H);

      const motion = root.ImageValidator.computeFrameMotion(frame.data, prevLuma, ANALYSIS_W, ANALYSIS_H);
      prevLuma = motion.luma;

      const thresholds = getThresholds();
      const targetAngle = getTargetAngle();
      const minPreviewLaplacian = Math.max(35, (thresholds.minLaplacianVariance || 100) * 0.55);
      const roiResult = root.ImageValidator.analyzeCenterRoi(
        frame.data,
        ANALYSIS_W,
        ANALYSIS_H,
        thresholds,
        0.14
      );
      const angleEval = root.ImageValidator.evaluateAngleTarget(
        tiltDeg,
        targetAngle.min,
        targetAngle.max
      );

      // Desbloqueo anti-duplicados después de auto-captura
      if (needsReposition && !capturing) {
        const waited = now - lastShotAtMs >= REPOSITION_MIN_WAIT_MS;
        const movedOptically = motion.meanDiff != null && motion.meanDiff > OPTICAL_MOVE_RESET_THRESHOLD;
        const movedTilt = lastShotTilt != null && tiltDeg != null && Math.abs(tiltDeg - lastShotTilt) > TILT_MOVE_RESET_DEG;
        const movedHeading =
          lastShotHeading != null &&
          compassHeading != null &&
          circularAngleDiff(compassHeading, lastShotHeading) > HEADING_MOVE_RESET_DEG;
        if (waited && (movedOptically || movedTilt || movedHeading)) {
          needsReposition = false;
        }
      }

      const stableOk =
        motion.meanDiff != null &&
        motion.meanDiff <= OPTICAL_STABLE_THRESHOLD &&
        (gyroSpeed == null || gyroSpeed <= GYRO_STABLE_THRESHOLD);
      const angleOk = angleEval.inRange;
      const sharpOk = roiResult.laplacianVariance >= minPreviewLaplacian;
      const lightOk =
        roiResult.overexposedRatio <= (thresholds.maxOverexposedRatio || 0.15) &&
        roiResult.underexposedRatio <= (thresholds.maxUnderexposedRatio || 0.15) &&
        roiResult.meanBrightness >= MIN_BRIGHTNESS_LIVE;

      const allReady = stableOk && angleOk && sharpOk && lightOk && !needsReposition && !capturing;

      let holdProgress = 0;
      if (allReady && autoCaptureEnabled) {
        if (holdStartMs == null) holdStartMs = now;
        holdProgress = Math.min(1, (now - holdStartMs) / HOLD_TARGET_MS);
      } else {
        holdStartMs = null;
      }

      const checks = { stableOk, angleOk, sharpOk, lightOk };
      const coachMessage = pickCoachMessage(checks, angleEval, roiResult, targetAngle, needsReposition);

      onTelemetry({
        active: active,
        capturing: capturing,
        torchSupported: torchSupported,
        torchEnabled: torchEnabled,
        autoCaptureEnabled: autoCaptureEnabled,
        needsReposition: needsReposition,
        tiltDeg: tiltDeg != null ? Number(tiltDeg.toFixed(1)) : null,
        headingDeg: compassHeading != null ? Number(compassHeading.toFixed(1)) : null,
        targetAngle: targetAngle,
        angleEval: angleEval,
        opticalMotion: motion.meanDiff,
        gyroSpeed: gyroSpeed != null ? Number(gyroSpeed.toFixed(1)) : null,
        laplacianVariance: roiResult.laplacianVariance,
        meanBrightness: roiResult.meanBrightness,
        overexposedRatio: roiResult.overexposedRatio,
        underexposedRatio: roiResult.underexposedRatio,
        checks: checks,
        allReady: allReady,
        holdProgress: holdProgress,
        coachMessage: coachMessage,
      });

      if (allReady && autoCaptureEnabled && holdProgress >= 1) {
        triggerCapture('auto');
      }
    }

    return {
      start: start,
      stop: stop,
      isActive: function () { return active; },
      toggleTorch: toggleTorch,
      setAutoCapture: setAutoCapture,
      resetRepositionLock: resetRepositionLock,
      triggerCapture: function () { return triggerCapture('manual'); },
      getState: function () {
        return {
          active: active,
          torchSupported: torchSupported,
          torchEnabled: torchEnabled,
          autoCaptureEnabled: autoCaptureEnabled,
        };
      },
    };
  }

  root.LiveScanner = {
    createScanner: createScanner,
  };
})(typeof self !== 'undefined' ? self : this);
