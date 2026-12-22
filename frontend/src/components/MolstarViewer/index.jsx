import React, { useEffect, useRef, useState, useCallback, useImperativeHandle, forwardRef, useContext, useMemo } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { ThemeContext } from '../ThemeProvider/ThemeProvider';
import { confidenceSelections, computeAveragePlddt, computeAllDomainPlddt } from './plddt';

const hexToRgb = (hex) => {
  const h = hex.replace('#', '');
  return {
    r: parseInt(h.substring(0, 2), 16),
    g: parseInt(h.substring(2, 4), 16),
    b: parseInt(h.substring(4, 6), 16),
  };
};

const DOMAIN_COLORS = {
  nD1: '#90cdf4', nD2: '#9ae6b4', nD3: '#fbd38d', nD4: '#f687b3',
  nD5: '#b794f4', nD6: '#76e4f7', nD7: '#feb2b2', nD8: '#e9d8fd',
  nD9: '#fbb6ce', nD10: '#c6f6d5',
};

const getDomainColor = (domainId) => DOMAIN_COLORS[domainId] || '#a0aec0';

const NON_DOMAIN_COLOR = { r: 140, g: 140, b: 140 };
const BINDING_SITE_COLOR = { r: 239, g: 68, b: 68 };   // #ef4444 red
const ACTIVE_SITE_COLOR = { r: 217, g: 119, b: 6 };    // #d97706 amber

// Stable bg color objects (avoid recreating every render)
const BG_DARK = { r: 26, g: 28, b: 42 };
const BG_LIGHT = { r: 233, g: 230, b: 222 };

const rgbToHex = (r, g, b) =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

const inspectAndTrimSnapshot = (dataUrl, fallbackBg = '#ffffff') =>
  new Promise((resolve) => {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (!width || !height) {
        resolve(null);
        return;
      }
      try {
        const work = document.createElement('canvas');
        work.width = width;
        work.height = height;
        const ctx = work.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve({ dataUrl, width, height, frameBg: fallbackBg, transparent: false, hasContent: true });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const { data } = ctx.getImageData(0, 0, width, height);

        const cornerIdx = [
          0,
          (width - 1) * 4,
          (height - 1) * width * 4,
          ((height - 1) * width + (width - 1)) * 4,
        ];
        // Any transparent corner means the frame was rendered with alpha transparency
        // (even if a zoomed-in structure touches one of the other corners).
        const transparent = cornerIdx.some((idx) => data[idx + 3] < 12);
        let bgR = 255;
        let bgG = 255;
        let bgB = 255;
        if (!transparent) {
          // Pick the majority corner color so a structure overlapping one corner doesn't corrupt background detection
          const counts = new Map();
          let bestCount = 0;
          let bestRgb = null;
          for (const idx of cornerIdx) {
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const key = `${r >> 2},${g >> 2},${b >> 2}`;
            const next = (counts.get(key) || 0) + 1;
            counts.set(key, next);
            if (next > bestCount) {
              bestCount = next;
              bestRgb = [r, g, b];
            }
          }
          if (bestRgb && bestCount >= 2) {
            [bgR, bgG, bgB] = bestRgb;
          } else {
            const fb = hexToRgb(fallbackBg);
            bgR = fb.r;
            bgG = fb.g;
            bgB = fb.b;
          }
        }
        const frameBg = transparent ? '#ffffff' : rgbToHex(bgR, bgG, bgB);

        const step = width * height > 2000000 ? 2 : 1;
        let maxAlpha = 0;
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        let contentCount = 0;

        for (let y = 0; y < height; y += step) {
          const rowOff = y * width * 4;
          for (let x = 0; x < width; x += step) {
            const idx = rowOff + x * 4;
            const a = data[idx + 3];
            if (a > maxAlpha) maxAlpha = a;

            let isContent = false;
            if (transparent) {
              isContent = a > 12;
            } else if (a > 12) {
              const diff =
                Math.abs(data[idx] - bgR) +
                Math.abs(data[idx + 1] - bgG) +
                Math.abs(data[idx + 2] - bgB);
              isContent = diff > 20;
            }

            if (isContent) {
              contentCount += 1;
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
        }

        if (maxAlpha === 0) {
          resolve(null);
          return;
        }

        const hasContent = contentCount > 8 && maxX > minX && maxY > minY;
        if (!hasContent) {
          resolve({ dataUrl, width, height, frameBg, transparent, hasContent: false });
          return;
        }

        // Tightly crop empty margins around the structure while keeping a crisp ~4% breathing margin
        const rawW = maxX - minX + step;
        const rawH = maxY - minY + step;
        const pad = Math.max(8, Math.round(Math.max(rawW, rawH) * 0.04));
        const cropX = Math.max(0, minX - pad);
        const cropY = Math.max(0, minY - pad);
        const cropRight = Math.min(width, maxX + step + pad);
        const cropBottom = Math.min(height, maxY + step + pad);
        const cropW = cropRight - cropX;
        const cropH = cropBottom - cropY;

        if (cropW > 0 && cropH > 0 && (cropW < width * 0.96 || cropH < height * 0.96)) {
          const out = document.createElement('canvas');
          out.width = cropW;
          out.height = cropH;
          const outCtx = out.getContext('2d');
          if (outCtx) {
            outCtx.drawImage(work, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
            resolve({
              dataUrl: out.toDataURL('image/png'),
              width: cropW,
              height: cropH,
              frameBg,
              transparent,
              hasContent: true,
            });
            return;
          }
        }

        resolve({ dataUrl, width, height, frameBg, transparent, hasContent: true });
      } catch (_) {
        resolve({ dataUrl, width, height, frameBg: fallbackBg, transparent: false, hasContent: true });
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });

const isBinaryUrl = (u) => u.includes('.bcif.gz') || u.includes('.bcif') || u.includes('encoding=bcif');

const MolstarViewer = forwardRef(({ accession, domains, features, externalUrl = null, fallbackUrl = null, colorMode = 'domains', onConfidenceChange }, ref) => {
  const containerRef = useRef(null);
  const pluginRef = useRef(null);
  const initedRef = useRef(false); // prevent double-init from StrictMode
  const [status, setStatus] = useState('idle'); // idle | loading | ready | error | no-structure
  const [errorMsg, setErrorMsg] = useState('');
  const [confidenceSource, setConfidenceSource] = useState(null);
  const [confidenceData, setConfidenceData] = useState(null);
  const [confidence, setConfidence] = useState(null);
  const [confidenceAverage, setConfidenceAverage] = useState(null);
  const [confidenceError, setConfidenceError] = useState('');
  const [colorError, setColorError] = useState('');
  const colorQueueRef = useRef(Promise.resolve());
  const prevDomainsColorKeyRef = useRef(null);
  const onConfidenceChangeRef = useRef(onConfidenceChange);
  onConfidenceChangeRef.current = onConfidenceChange;
  const { dark } = useContext(ThemeContext);

  const domainAverages = useMemo(
    () => computeAllDomainPlddt(confidenceData, domains),
    [confidenceData, domains]
  );

  // Theme-aware background color
  const bgColor = dark ? '#1a1c2a' : '#e9e6de';
  const molstarBg = dark ? BG_DARK : BG_LIGHT;

  // Stable reference to domains for coloring (only changes when content changes)
  const coloringKey = useMemo(() => JSON.stringify([domains, features]), [domains, features]);

  // Expose focusDomain, resetView, and captureSnapshot methods to parent
  useImperativeHandle(ref, () => ({
    focusDomain: (range) => {
      const inst = pluginRef.current;
      if (!inst) return;
      try { inst.visual.focus([{ struct_asym_id: 'A', start_residue_number: range.start, end_residue_number: range.end }]); } catch (_) {}
    },
    resetView: () => {
      const inst = pluginRef.current;
      if (!inst) return;
      try { inst.visual.reset({ camera: true, theme: false }); } catch (_) {}
    },
    /**
     * Captures the currently displayed 3D structure at its exact live camera
     * orientation, zoom, and coloring without mutating the camera.
     */
    captureSnapshot: async () => {
      const inst = pluginRef.current;
      const root = containerRef.current;
      if (!root) return null;

      let fallbackCandidate = null;
      const tryValidate = async (uri) => {
        const info = await inspectAndTrimSnapshot(uri, bgColor);
        if (!info) return null;
        if (info.hasContent) return info;
        if (!fallbackCandidate) fallbackCandidate = info;
        return null;
      };

      // Tier 1: Mol* ViewportScreenshotHelper (offscreen ImagePass — preserves exact orientation even with preserveDrawingBuffer: false)
      // Render supersampled (~2.5× live viewport aspect, capped at 2200px) so trimming empty margins leaves a crisp high-res image.
      const helper = inst?.plugin?.helpers?.viewportScreenshot;
      const liveCanvas = root.querySelector('canvas');
      if (helper && typeof helper.getImageDataUri === 'function') {
        const valuesSubject = helper.behaviors?.values;
        const prevValues = valuesSubject?.value ?? helper.values;
        if (valuesSubject && typeof valuesSubject.next === 'function' && prevValues && 'transparent' in prevValues) {
          const baseNext = { ...prevValues, transparent: true };
          if (prevValues.axes && typeof prevValues.axes === 'object' && 'name' in prevValues.axes) {
            baseNext.axes = { name: 'off', params: {} };
          }

          // Try supersampled custom resolution preserving exact live viewport aspect ratio first
          const cw = liveCanvas?.clientWidth || root.clientWidth || 800;
          const ch = liveCanvas?.clientHeight || root.clientHeight || 600;
          const scaleFactor = Math.min(3, 2400 / Math.max(cw, ch, 1));
          const hiW = Math.max(800, Math.round(cw * scaleFactor));
          const hiH = Math.max(480, Math.round(ch * scaleFactor));

          if (prevValues.resolution && typeof prevValues.resolution === 'object' && 'name' in prevValues.resolution) {
            try {
              valuesSubject.next({
                ...baseNext,
                resolution: { name: 'custom', params: { width: hiW, height: hiH } },
              });
              const uri = await helper.getImageDataUri();
              const valid = await tryValidate(uri);
              if (valid) return valid;
            } catch (_) {
              // Fall through to viewport resolution
            } finally {
              try { valuesSubject.next(prevValues); } catch (_) {}
            }
          }

          try {
            valuesSubject.next(baseNext);
            const uri = await helper.getImageDataUri();
            const valid = await tryValidate(uri);
            if (valid) return valid;
          } catch (_) {
            // Fall through to default screenshot settings
          } finally {
            try { valuesSubject.next(prevValues); } catch (_) {}
          }
        }

        try {
          const uri = await helper.getImageDataUri();
          const valid = await tryValidate(uri);
          if (valid) return valid;
        } catch (_) {}
      }

      // Tier 2: Read WebGL canvas synchronously right after Mol* completes a forced draw frame
      const canvas = liveCanvas;
      const canvas3d = inst?.plugin?.canvas3d;
      if (canvas && canvas3d && typeof canvas3d.requestDraw === 'function' && canvas3d.didDraw?.subscribe) {
        try {
          const uri = await new Promise((resolve) => {
            let done = false;
            let sub = null;
            const finish = (val) => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              try { sub?.unsubscribe?.(); } catch (_) {}
              resolve(val);
            };
            const timer = setTimeout(() => finish(null), 900);
            sub = canvas3d.didDraw.subscribe(() => {
              try {
                finish(canvas.toDataURL('image/png'));
              } catch (_) {
                finish(null);
              }
            });
            try {
              canvas3d.requestDraw(true);
            } catch (_) {
              finish(null);
            }
          });
          const valid = await tryValidate(uri);
          if (valid) return valid;
        } catch (_) {}
      }

      // Tier 3: Direct canvas read (2D fallback canvas or WebGL with preserveDrawingBuffer)
      if (canvas && typeof canvas.toDataURL === 'function') {
        try {
          if (canvas3d && typeof canvas3d.commit === 'function') {
            canvas3d.commit(true);
          }
        } catch (_) {}
        try {
          const uri = canvas.toDataURL('image/png');
          const valid = await tryValidate(uri);
          if (valid) return valid;
        } catch (_) {}
      }

      return fallbackCandidate;
    },
  }));

  const applyColoring = useCallback(async (instance, doms, feats) => {
    if (!instance) return;
    // Guard: check the plugin internals are actually ready
    try {
      if (!instance.plugin?.managers?.structure?.hierarchy?.current?.structures?.length) return;
    } catch (_) { return; }

    const selectionData = [];

    // Domain coloring first
    (doms || []).forEach((domain) => {
      const color = hexToRgb(getDomainColor(domain.domain_id));
      (domain.ranges || []).forEach((range) => {
        selectionData.push({
          struct_asym_id: 'A',
          start_residue_number: range.start,
          end_residue_number: range.end,
          color,
        });
      });
    });

    // Feature coloring (binding sites red, active sites amber) – applied after
    // domains so they override the domain color at those residues
    (feats || []).forEach((f) => {
      const isActive = (f.type || '').toLowerCase() === 'active site';
      selectionData.push({
        struct_asym_id: 'A',
        start_residue_number: f.location.start,
        end_residue_number: f.location.end,
        color: isActive ? ACTIVE_SITE_COLOR : BINDING_SITE_COLOR,
      });
    });

    if (selectionData.length === 0) {
      await instance.visual.clearSelection();
    } else {
      await instance.visual.select({
        data: selectionData,
        nonSelectedColor: NON_DOMAIN_COLOR,
      });
    }
  }, []);

  // Main init effect - re-run when accession or externalUrl changes
  useEffect(() => {
    if (!accession || !containerRef.current) return;
    if (typeof window.PDBeMolstarPlugin === 'undefined') {
      setStatus('error');
      setErrorMsg('PDBe Molstar plugin not loaded');
      return;
    }

    // Tearing down a previous instance before creating a new one
    // (handles both StrictMode double-mount and externalUrl changes)
    let destroyed = false;
    const instance = new window.PDBeMolstarPlugin();
    pluginRef.current = instance;
    let renderStarted = false;
    initedRef.current = true;

    const bgObj = dark ? BG_DARK : BG_LIGHT;
    const buildOptions = (url, binary) => ({
      customData: {
        url,
        format: 'cif',
        binary,
      },
      visualStyle: 'cartoon',
      bgColor: bgObj,
      hideControls: true,
      hideCanvasControls: ['expand', 'animation', 'controlToggle', 'controlInfo'],
      landscape: true,
      reactive: true,
      sequencePanel: false,
      pdbeLink: false,
      loadingOverlay: true,
    });

    const hasStructures = (inst) => {
      try {
        return (inst.plugin?.managers?.structure?.hierarchy?.current?.structures?.length || 0) > 0;
      } catch (_) {
        return false;
      }
    };

    const waitForStructure = (inst, maxWait) => new Promise((resolve, reject) => {
      if (destroyed) { reject(new Error('destroyed')); return; }
      if (hasStructures(inst)) { resolve(true); return; }
      const start = Date.now();
      const check = () => {
        if (destroyed) { reject(new Error('destroyed')); return; }
        if (hasStructures(inst)) {
          resolve(true);
          return;
        }
        if (Date.now() - start >= maxWait) {
          resolve(false);
          return;
        }
        setTimeout(check, 500);
      };
      setTimeout(check, 1000);
    });

    const init = async () => {
      setStatus('loading');
      setErrorMsg('');
      setConfidenceSource(null);
      setConfidenceData(null);
      setConfidence(null);
      setConfidenceAverage(null);
      setConfidenceError('');
      setColorError('');
      prevDomainsColorKeyRef.current = null;

      try {
        let structureUrl;
        let isBinary = false;

        if (externalUrl) {
          // Use externally provided structure URL (e.g. PDB)
          structureUrl = externalUrl;
          isBinary = isBinaryUrl(externalUrl);
        } else {
          // Fetch structure URL from AlphaFold DB
          const res = await fetch(`https://alphafold.ebi.ac.uk/api/prediction/${accession}`);
          if (destroyed) return;
          if (!res.ok) {
            if (res.status === 404) {
              setStatus('no-structure');
              return;
            }
            throw new Error(`AFDB API error: ${res.status}`);
          }

          const data = await res.json();
          if (destroyed) return;
          if (!data || data.length === 0) {
            setStatus('no-structure');
            return;
          }

          const entry = data[0];
          setConfidenceSource({ url: entry.plddtDocUrl, chainId: entry.chainId || 'A' });
          structureUrl = entry.bcifUrl || entry.cifUrl;
          if (!structureUrl) {
            setStatus('no-structure');
            return;
          }
          isBinary = !!entry.bcifUrl;
        }

        const primaryMaxWait = externalUrl && fallbackUrl ? 5000 : 30000;
        let loaded = false;
        let primaryErr = null;
        try {
          renderStarted = true;
          await instance.render(containerRef.current, buildOptions(structureUrl, isBinary));
          if (destroyed) return;
          loaded = await waitForStructure(instance, primaryMaxWait);
          if (destroyed) return;
        } catch (err) {
          if (destroyed || err.message === 'destroyed') return;
          primaryErr = err;
        }

        if ((!loaded || primaryErr) && externalUrl && fallbackUrl) {
          try { instance.clear(); } catch (_) {}
          pluginRef.current = null;
          if (destroyed) return;

          const fallbackInstance = new window.PDBeMolstarPlugin();
          pluginRef.current = fallbackInstance;
          renderStarted = true;
          await fallbackInstance.render(containerRef.current, buildOptions(fallbackUrl, isBinaryUrl(fallbackUrl)));
          if (destroyed) return;

          const fallbackLoaded = await waitForStructure(fallbackInstance, 30000);
          if (destroyed) return;
          if (!fallbackLoaded) {
            throw new Error('Failed to load fallback structure');
          }
        } else if (primaryErr) {
          throw primaryErr;
        }

        setStatus('ready');
      } catch (err) {
        if (destroyed || err.message === 'destroyed') return;
        console.error('MolstarViewer init error:', err);
        setStatus('error');
        setErrorMsg(err.message || 'Failed to load structure');
      }
    };

    init();

    return () => {
      destroyed = true;
      if (renderStarted && pluginRef.current) {
        try { pluginRef.current.clear(); } catch (_) {}
      }
      pluginRef.current = null;
      initedRef.current = false;
    };
    // Re-init when accession, externalUrl, or fallbackUrl changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accession, externalUrl, fallbackUrl]);

  // Update bg color when theme changes (don't re-init the whole plugin)
  useEffect(() => {
    const inst = pluginRef.current;
    if (!inst || status !== 'ready') return;
    try {
      inst.canvas.setBgColor(molstarBg);
    } catch (_) {}
    
    try {
      const root = containerRef.current;
      if (root) {
        root.querySelectorAll('.msp-plugin, .msp-viewport, .msp-layout-main, .msp-canvas').forEach((el) => {
          el.style.backgroundColor = bgColor;
        });
      }
    } catch (_) {}
  }, [dark, molstarBg, bgColor, status]);


  useEffect(() => {
    if (externalUrl || confidenceData || !confidenceSource) return;
    const controller = new AbortController();
    setConfidenceError('');
    const loadConfidence = async () => {
      try {
        if (!confidenceSource.url) throw new Error('Confidence data is not available for this model');
        const response = await fetch(confidenceSource.url, { signal: controller.signal });
        if (!response.ok) throw new Error(`AFDB confidence request failed: ${response.status}`);
        const data = await response.json();
        const selections = confidenceSelections(data, confidenceSource.chainId);
        const avg = computeAveragePlddt(data);
        if (!controller.signal.aborted) {
          setConfidenceData(data);
          setConfidence(selections);
          setConfidenceAverage(avg);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to load pLDDT confidence:', err);
        setConfidenceError(err.message || 'Failed to load confidence data');
      }
    };
    loadConfidence();
    return () => controller.abort();
  }, [externalUrl, confidenceData, confidenceSource]);

  useEffect(() => {
    const notify = onConfidenceChangeRef.current;
    if (typeof notify !== 'function') return;

    if (externalUrl) {
      notify({ average: null, domainAverages: {}, loading: false, error: '' });
      return;
    }

    if (confidence) {
      notify({ average: confidenceAverage, domainAverages, loading: false, error: '' });
      return;
    }

    if (confidenceError) {
      notify({ average: null, domainAverages: {}, loading: false, error: confidenceError });
      return;
    }

    if (status === 'error' || status === 'no-structure') {
      notify({ average: null, domainAverages: {}, loading: false, error: errorMsg || '' });
      return;
    }

    if (status === 'loading' || confidenceSource) {
      notify({ average: null, domainAverages: {}, loading: true, error: '' });
      return;
    }

    notify({ average: null, domainAverages: {}, loading: false, error: '' });
  }, [externalUrl, confidence, confidenceAverage, domainAverages, confidenceError, status, errorMsg, confidenceSource]);

  // Serialize coloring updates so a slower previous selection cannot overwrite the latest mode.
  useEffect(() => {
    const instance = pluginRef.current;
    if (status !== 'ready' || !instance || (colorMode === 'plddt' && !confidence)) return;
    if (colorMode !== 'plddt') {
      const domainsColorKey = `${accession}|${externalUrl || ''}|${coloringKey}|${colorMode}`;
      if (prevDomainsColorKeyRef.current === domainsColorKey) {
        return;
      }
      prevDomainsColorKeyRef.current = domainsColorKey;
    } else {
      prevDomainsColorKeyRef.current = null;
    }
    let cancelled = false;
    setColorError('');
    colorQueueRef.current = colorQueueRef.current.then(async () => {
      if (cancelled || pluginRef.current !== instance) return;
      if (colorMode === 'plddt') {
        await instance.visual.select({ data: confidence, nonSelectedColor: NON_DOMAIN_COLOR });
      } else {
        await applyColoring(instance, domains, features);
      }
    }).catch((err) => {
      console.error('Failed to apply structure coloring:', err);
      if (!cancelled) setColorError('Failed to apply structure coloring');
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coloringKey, status, colorMode, confidence, applyColoring]);

  return (
    <div className="flex flex-col w-full h-full min-h-0">
      {status === 'ready' && !externalUrl && ((colorMode === 'plddt' && !confidence) || colorError) && (
        <div className="mb-2 text-xs font-medium text-content-secondary">
          {colorMode === 'plddt' && !confidence && (
            <div>
              {confidenceError ? (
                <span role="alert" className="text-err">{confidenceError}</span>
              ) : (
                <span>Loading pLDDT confidence…</span>
              )}
            </div>
          )}
          {colorError && <div role="alert" className="mt-1 text-err">{colorError}</div>}
        </div>
      )}

      <div className="relative w-full flex-1 min-h-[200px] lg:min-h-[300px] rounded-lg overflow-hidden border border-brd/40"
           style={{ backgroundColor: bgColor }}>
      {/* Molstar container */}
      <div ref={containerRef} className="absolute inset-0" />

      {/* Loading overlay */}
      {status === 'loading' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center z-10"
             style={{ backgroundColor: bgColor }}>
          <Loader2 className="w-8 h-8 text-brand animate-spin mb-3" />
          <span className="text-sm text-content-secondary">Loading 3D structure...</span>
          <span className="text-xs text-content-muted mt-1">{externalUrl ? 'Fetching from PDB' : 'Fetching from AlphaFold DB'}</span>
        </div>
      )}

      {/* No structure available */}
      {status === 'no-structure' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center z-10">
          <AlertCircle className="w-8 h-8 text-content-muted mb-3" />
          <span className="text-sm text-content-secondary">No AlphaFold structure available</span>
          <span className="text-xs text-content-muted mt-1">for accession {accession}</span>
        </div>
      )}

      {/* Error state */}
      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center z-10">
          <AlertCircle className="w-8 h-8 text-err mb-3" />
          <span className="text-sm text-err">Failed to load structure</span>
          <span className="text-xs text-content-muted mt-1">{errorMsg}</span>
        </div>
      )}
      </div>
    </div>
  );
});

MolstarViewer.displayName = 'MolstarViewer';

export default MolstarViewer;
export { getDomainColor, DOMAIN_COLORS, hexToRgb };
