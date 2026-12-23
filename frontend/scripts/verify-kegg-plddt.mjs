#!/usr/bin/env node
/**
 * Black-box Playwright E2E acceptance test for:
 *   R1 — Clickable KEGG links (`https://www.kegg.jp/entry/<id>`) across graph views
 *   R2 — Average pLDDT readout + larger, readable, non-clipped/non-overlapping fonts
 *
 * Expects backend on 127.0.0.1:8020 and frontend dev server on http://127.0.0.1:5173/NEBULA/
 * (override via NEBULA_URL env var). Uses `playwright-core` with `channel: 'chrome'`.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = process.env.NEBULA_URL || 'http://127.0.0.1:5173/NEBULA/';
const CHANNEL = process.env.BROWSER_CHANNEL || 'chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OFFLINE_MOLSTAR_CSS = `
.msp-plugin { position: relative; width: 100%; height: 100%; overflow: hidden; }
.msp-viewport { position: relative; width: 100%; height: 100%; }
.msp-canvas { width: 100%; height: 100%; display: block; }
`;

const OFFLINE_MOLSTAR_JS = `
(function () {
  if (window.PDBeMolstarPlugin) return;
  window.PDBeMolstarPlugin = function PDBeMolstarPlugin() {
    var self = this;
    self._bg = { r: 233, g: 230, b: 222 };
    self._root = null;
    self._canvas = null;
    self.plugin = {
      managers: {
        structure: {
          hierarchy: { current: { structures: [] } }
        }
      }
    };
    function draw() {
      if (!self._canvas) return;
      var ctx = self._canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = 'rgb(' + self._bg.r + ',' + self._bg.g + ',' + self._bg.b + ')';
      ctx.fillRect(0, 0, self._canvas.width, self._canvas.height);
    }
    self.render = async function (container, options) {
      self._bg = (options && options.bgColor) || { r: 233, g: 230, b: 222 };
      container.innerHTML = '';
      var root = document.createElement('div');
      root.className = 'msp-plugin';
      var vp = document.createElement('div');
      vp.className = 'msp-viewport';
      var canvas = document.createElement('canvas');
      canvas.className = 'msp-canvas';
      canvas.width = 400;
      canvas.height = 300;
      vp.appendChild(canvas);
      root.appendChild(vp);
      container.appendChild(root);
      self._root = root;
      self._canvas = canvas;
      var url = options && options.customData && options.customData.url;
      var resp = await fetch(url);
      if (!resp.ok) throw new Error('Failed structure fetch: ' + resp.status);
      await resp.text();
      self.plugin.managers.structure.hierarchy.current.structures = [{ id: 'mock-structure' }];
      draw();
    };
    self.visual = {
      select: async function () { draw(); },
      clearSelection: async function () { draw(); },
      focus: function () {},
      reset: function () {}
    };
    self.canvas = {
      setBgColor: function (bg) { if (bg) self._bg = bg; draw(); }
    };
    self.clear = function () {
      if (self._root && self._root.parentNode) {
        self._root.parentNode.removeChild(self._root);
      }
      self.plugin.managers.structure.hierarchy.current.structures = [];
    };
  };
})();
`;

// Valid minimal 4-residue chain A mmCIF payload for deterministic Mol* rendering
const MOCK_CIF = `data_MOCK
_entry.id MOCK
#
loop_
_entity.id
_entity.type
1 polymer
#
loop_
_entity_poly.entity_id
_entity_poly.type
_entity_poly.nstd_linkage
_entity_poly.nstd_monomer
_entity_poly.pdbx_strand_id
1 'polypeptide(L)' no no A
#
loop_
_entity_poly_seq.entity_id
_entity_poly_seq.num
_entity_poly_seq.mon_id
_entity_poly_seq.hetero
1 1 ALA n
1 2 GLY n
1 3 VAL n
1 4 LEU n
#
loop_
_struct_asym.id
_struct_asym.pdbx_blank_PDB_chainid_flag
_struct_asym.pdbx_modified
_struct_asym.entity_id
_struct_asym.details
A N N 1 ?
#
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_entity_id
_atom_site.label_seq_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.B_iso_or_equiv
_atom_site.pdbx_formal_charge
_atom_site.auth_seq_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_atom_id
_atom_site.pdbx_PDB_model_num
ATOM 1  N N  . ALA A 1 1 ? 0.000  0.000 0.000 1.00 95.00 ? 1 ALA A N  1
ATOM 2  C CA . ALA A 1 1 ? 1.458  0.000 0.000 1.00 95.00 ? 1 ALA A CA 1
ATOM 3  C C  . ALA A 1 1 ? 2.009  1.420 0.000 1.00 95.00 ? 1 ALA A C  1
ATOM 4  O O  . ALA A 1 1 ? 1.251  2.390 0.000 1.00 95.00 ? 1 ALA A O  1
ATOM 5  N N  . GLY A 1 2 ? 3.320  1.540 0.000 1.00 85.00 ? 2 GLY A N  1
ATOM 6  C CA . GLY A 1 2 ? 3.970  2.840 0.000 1.00 85.00 ? 2 GLY A CA 1
ATOM 7  C C  . GLY A 1 2 ? 5.470  2.720 0.000 1.00 85.00 ? 2 GLY A C  1
ATOM 8  O O  . GLY A 1 2 ? 6.020  1.620 0.000 1.00 85.00 ? 2 GLY A O  1
ATOM 9  N N  . VAL A 1 3 ? 6.130  3.870 0.000 1.00 65.00 ? 3 VAL A N  1
ATOM 10 C CA . VAL A 1 3 ? 7.580  3.920 0.000 1.00 65.00 ? 3 VAL A CA 1
ATOM 11 C C  . VAL A 1 3 ? 8.130  5.340 0.000 1.00 65.00 ? 3 VAL A C  1
ATOM 12 O O  . VAL A 1 3 ? 7.380  6.310 0.000 1.00 65.00 ? 3 VAL A O  1
ATOM 13 N N  . LEU A 1 4 ? 9.450  5.460 0.000 1.00 35.00 ? 4 LEU A N  1
ATOM 14 C CA . LEU A 1 4 ? 10.100 6.760 0.000 1.00 35.00 ? 4 LEU A CA 1
ATOM 15 C C  . LEU A 1 4 ? 11.600 6.640 0.000 1.00 35.00 ? 4 LEU A C  1
ATOM 16 O O  . LEU A 1 4 ? 12.150 5.540 0.000 1.00 35.00 ? 4 LEU A O  1
#
`;

async function readDownloadText(download) {
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function parseReactionNetworkSvg(svgText) {
  const nodes = [];
  const nodesStart = svgText.indexOf('<g id="Nodes">');
  const section = nodesStart >= 0 ? svgText.slice(nodesStart) : svgText;
  const nodeGroupRe = /<g id="(?!Generation_\d+$|Nodes$|Text_Boxes$|Line_Annotations$|NEBULA_META$)([^"]+)"[^>]*>((?:(?!<g\b)[\s\S])*?)<\/g>/g;
  let m;
  while ((m = nodeGroupRe.exec(section)) !== null) {
    const id = m[1];
    if (/^Generation_\d+$/.test(id) || id === 'Nodes' || id === 'Text_Boxes' || id === 'Line_Annotations' || id === 'NEBULA_META') continue;
    const inner = m[2];
    let cx, cy, kind;
    const circle = inner.match(/<circle\b[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"/);
    const ellipse = inner.match(/<ellipse\b[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"/);
    const rect = inner.match(/<rect\b[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*width="([^"]+)"[^>]*height="([^"]+)"/);
    if (circle) {
      cx = parseFloat(circle[1]);
      cy = parseFloat(circle[2]);
      kind = 'compound';
    } else if (ellipse) {
      cx = parseFloat(ellipse[1]);
      cy = parseFloat(ellipse[2]);
      kind = 'ec';
    } else if (rect) {
      cx = parseFloat(rect[1]) + parseFloat(rect[3]) / 2;
      cy = parseFloat(rect[2]) + parseFloat(rect[4]) / 2;
      kind = id.endsWith('_r') ? 'reaction-in' : id.endsWith('_p') ? 'reaction-out' : 'reaction';
    }
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      nodes.push({ id, kind, x: cx, y: cy });
    }
  }
  return nodes;
}

function parseMetabolicMapSvg(svgText) {
  const nodes = [];
  const compoundsIdx = svgText.indexOf('<g id="Compounds">');
  const section = compoundsIdx >= 0 ? svgText.slice(compoundsIdx) : svgText;
  const gRe = /<g id="([^"]+)">\s*<circle\b[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"/g;
  let m;
  while ((m = gRe.exec(section)) !== null) {
    const id = m[1];
    const x = parseFloat(m[2]);
    const y = parseFloat(m[3]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      nodes.push({ id, x, y });
    }
  }
  return nodes;
}

function computeNetworkResetTransform(nodes, cw, ch) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y);
  }
  const pad = 60;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const graphH = maxY - minY || 1;
  const scale = Math.min(ch / graphH, 1.5);
  const tx = cw * 0.05 - minX * scale;
  const ty = (ch - graphH * scale) / 2 - minY * scale;
  return { x: tx, y: ty, k: scale };
}

function computeMapResetTransform(nodes, cw, ch) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y);
  }
  const pad = 60;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const gw = maxX - minX || 1;
  const gh = maxY - minY || 1;
  const scale = Math.min(cw / gw, ch / gh, 1.5);
  const tx = (cw - gw * scale) / 2 - minX * scale;
  const ty = (ch - gh * scale) / 2 - minY * scale;
  return { x: tx, y: ty, k: scale };
}

async function openDock(page) {
  if (!(await page.locator('[data-tour="dock-expanded"]').count())) {
    await page.locator('[data-tour="dock-bar"] button.flex-1').click();
    await page.waitForSelector('[data-tour="dock-expanded"]');
  }
  await sleep(200);
}

async function closeDock(page) {
  if (await page.locator('[data-tour="dock-expanded"]').count()) {
    await page.mouse.click(40, 600);
    await sleep(250);
  }
}

async function searchCompound(page, id, label) {
  await openDock(page);
  // Remove extra queries if any
  const inputs = page.locator('input[placeholder="Target *"]');
  const input = inputs.first();
  await input.click();
  await input.fill(id);
  await page.locator(`li:has-text("${label}")`).first().click();
  await page.locator('button:has-text("Explore")').click();
  await page.waitForSelector('[data-tour="view-switcher"]', { timeout: 120000 });
  await page.waitForFunction(() => !document.body.innerText.includes('Tracing paths'), null, { timeout: 120000 });
  await sleep(1000);
  await closeDock(page);
}

async function searchCompoundsSet(page, id, label) {
  await openDock(page);
  const modeSelect = page.locator('[data-tour="dock-expanded"] select').first();
  await modeSelect.selectOption('compounds');
  const input = page.locator('input[placeholder="Add a compound…"]').first();
  await input.click();
  await input.fill(id);
  await page.locator(`li:has-text("${label}")`).first().click();
  await page.locator('button:has-text("Explore")').click();
  await page.waitForSelector('[data-tour="view-switcher"]', { timeout: 120000 });
  await page.waitForFunction(() => !document.body.innerText.includes('Tracing paths'), null, { timeout: 120000 });
  await sleep(1000);
  await closeDock(page);
}

async function switchView(page, name) {
  await page.locator('[data-tour="view-switcher"] button', { hasText: name }).first().click();
  await sleep(1200);
}

async function advanceAllGenerations(page) {
  for (let i = 0; i < 400; i += 1) {
    const next = page.locator('button[title="Next generation"]:visible');
    if (!(await next.count()) || (await next.isDisabled())) break;
    await next.click();
    await sleep(25);
  }
  await sleep(400);
}

async function clickWorldPoint(page, canvasRect, transform, wx, wy) {
  // Ensure target screen coordinate is inside safe clickable region
  // (avoiding top controls, bottom timeline/ViewSwitcher, right NodeInfoPanel)
  const minSx = canvasRect.x + 80;
  const maxSx = canvasRect.x + Math.max(200, canvasRect.width - 430);
  const minSy = canvasRect.y + 80;
  const maxSy = canvasRect.y + canvasRect.height - 150;

  const panelLoc = page.locator('[data-testid="node-info-panel"]:visible').first();
  const panelBox = (await panelLoc.count()) && (await panelLoc.isVisible())
    ? await panelLoc.boundingBox()
    : null;

  const isInsidePanel = (x, y) => panelBox && (
    x >= panelBox.x - 4 &&
    x <= panelBox.x + panelBox.width + 4 &&
    y >= panelBox.y - 4 &&
    y <= panelBox.y + panelBox.height + 4
  );

  let sx = canvasRect.x + transform.x + wx * transform.k;
  let sy = canvasRect.y + transform.y + wy * transform.k;

  if (sx < minSx || sx > maxSx || sy < minSy || sy > maxSy || isInsidePanel(sx, sy)) {
    let targetSx = canvasRect.x + canvasRect.width * 0.38;
    targetSx = Math.max(minSx, Math.min(maxSx, targetSx));
    if (panelBox && targetSx >= panelBox.x - 16) {
      targetSx = Math.max(minSx, panelBox.x - 40);
    }
    const targetSy = canvasRect.y + canvasRect.height * 0.42;
    const totalDx = targetSx - sx;
    const totalDy = targetSy - sy;
    // Pan from top-left empty margin in chunks, keeping drag start clear of NodeInfoPanel
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(totalDx), Math.abs(totalDy)) / 300));
    const stepDx = totalDx / steps;
    const stepDy = totalDy / steps;
    for (let s = 0; s < steps; s += 1) {
      const startX = Math.min(maxSx - 20, canvasRect.x + 20 + (stepDx < 0 ? 320 : 0));
      const startY = canvasRect.y + 80 + (stepDy < 0 ? 320 : 0);
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + stepDx, startY + stepDy, { steps: 6 });
      await page.mouse.up();
      await sleep(80);
      transform.x += stepDx;
      transform.y += stepDy;
    }
    sx = canvasRect.x + transform.x + wx * transform.k;
    sy = canvasRect.y + transform.y + wy * transform.k;
  }

  await page.mouse.click(sx, sy);
  await sleep(300);
}

async function verifyR1PanelReadabilityAndGeometry(page, panelTestId, contextLabel) {
  const result = await page.evaluate(({ testId }) => {
    const isVisible = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const panel = Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)).find((el) => isVisible(el));
    if (!panel) return { error: `Panel [data-testid="${testId}"] not found or not visible` };

    const panelRect = panel.getBoundingClientRect();
    const minWidth = testId === 'node-info-panel' ? 300 : 320;
    const widthIssues = [];
    if (panelRect.width < minWidth) {
      widthIssues.push(`width=${panelRect.width.toFixed(1)}px (expected >= ${minWidth}px)`);
    }

    const overlapIssues = [];
    if (testId === 'node-info-panel') {
      const obstacles = [];
      const helpBtn = document.querySelector('[data-tour="help-btn"]');
      if (isVisible(helpBtn)) obstacles.push({ name: 'help-btn', rect: helpBtn.getBoundingClientRect() });

      const viewSwitcher = document.querySelector('[data-tour="view-switcher"]');
      if (isVisible(viewSwitcher)) obstacles.push({ name: 'view-switcher', rect: viewSwitcher.getBoundingClientRect() });

      const genBarCandidates = Array.from(
        document.querySelectorAll('.pointer-events-none.absolute.inset-x-0.bottom-0.z-30 .pointer-events-auto'),
      );
      for (const el of genBarCandidates) {
        if (isVisible(el)) {
          obstacles.push({ name: 'GenerationControls', rect: el.getBoundingClientRect() });
        }
      }

      for (const obs of obstacles) {
        const overlapX = Math.min(panelRect.right, obs.rect.right) - Math.max(panelRect.left, obs.rect.left);
        const overlapY = Math.min(panelRect.bottom, obs.rect.bottom) - Math.max(panelRect.top, obs.rect.top);
        if (overlapX > 0.5 && overlapY > 0.5) {
          overlapIssues.push(
            `${testId} overlaps ${obs.name} (${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px)`,
          );
        }
      }
    }

    const hasDirectText = (el) => Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0,
    );

    const fontIssues = [];
    const clipIssues = [];

    // 1. Every visible text element >= 12px + non-inline horizontal clipping check
    for (const el of panel.querySelectorAll('*')) {
      if (!isVisible(el)) continue;
      const cs = getComputedStyle(el);
      const fs = parseFloat(cs.fontSize);

      if (hasDirectText(el) && !(fs >= 12)) {
        fontIssues.push(`text "${el.textContent.trim().slice(0, 40)}" fontSize=${fs}px (< 12px)`);
      }

      if (cs.display !== 'inline') {
        const isRelevant = (
          el.tagName === 'A' ||
          el.tagName === 'BUTTON' ||
          el.tagName === 'P' ||
          el.tagName === 'H3' ||
          el.tagName === 'H4' ||
          hasDirectText(el)
        );
        if (isRelevant && el.scrollWidth > el.clientWidth + 1) {
          clipIssues.push(
            `horizontal clip on <${el.tagName.toLowerCase()}> "${el.textContent.trim().slice(0, 40)}": scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`,
          );
        }
      }
    }

    // 2. Every visible KEGG <a> link and quick-search <button> >= 14px
    for (const link of panel.querySelectorAll('a[href*="kegg.jp/entry/"]')) {
      if (!isVisible(link)) continue;
      const fs = parseFloat(getComputedStyle(link).fontSize);
      if (!(fs >= 14)) {
        fontIssues.push(`KEGG link "${link.textContent.trim()}" fontSize=${fs}px (< 14px)`);
      }
    }
    for (const qBtn of panel.querySelectorAll('[data-testid^="quick-"]')) {
      if (!isVisible(qBtn)) continue;
      const fs = parseFloat(getComputedStyle(qBtn).fontSize);
      if (!(fs >= 14)) {
        fontIssues.push(`Quick button "${qBtn.textContent.trim()}" fontSize=${fs}px (< 14px)`);
      }
    }

    // 3. Primary values / equations >= 14px
    if (testId === 'node-info-panel') {
      // Field rows: 2-span rows where child 0 is field label and child 1 is primary value
      for (const row of panel.querySelectorAll('div.flex.items-start')) {
        if (!isVisible(row) || row.children.length !== 2) continue;
        const [labelEl, valEl] = row.children;
        if (labelEl.tagName === 'SPAN' && valEl.tagName === 'SPAN' && isVisible(valEl)) {
          const fs = parseFloat(getComputedStyle(valEl).fontSize);
          if (!(fs >= 14)) {
            fontIssues.push(
              `Field "${labelEl.textContent.trim()}" value "${valEl.textContent.trim().slice(0, 30)}" fontSize=${fs}px (< 14px)`,
            );
          }
        }
      }
      // Reactions (N) toggle and reaction ID headers
      for (const btn of panel.querySelectorAll('button')) {
        if (isVisible(btn) && btn.textContent.trim().startsWith('Reactions (')) {
          const fs = parseFloat(getComputedStyle(btn).fontSize);
          if (!(fs >= 14)) {
            fontIssues.push(`Reactions toggle "${btn.textContent.trim()}" fontSize=${fs}px (< 14px)`);
          }
        }
      }
    } else if (testId === 'pathway-inspector') {
      const h3 = panel.querySelector('h3');
      if (isVisible(h3)) {
        const fs = parseFloat(getComputedStyle(h3).fontSize);
        if (!(fs >= 14)) fontIssues.push(`Inspector h3 "${h3.textContent.trim()}" fontSize=${fs}px (< 14px)`);
      }

      // Equations in Steps (<ol> li p), Made by (<ul> li p), and Reaction section (<p>)
      const eqCandidates = new Set([
        ...panel.querySelectorAll('ol li p'),
        ...panel.querySelectorAll('ul li p'),
        ...Array.from(panel.querySelectorAll('p')).filter((p) => {
          const txt = p.textContent || '';
          return txt.includes('→') || txt.includes('=>');
        }),
      ]);
      for (const eqEl of eqCandidates) {
        if (!isVisible(eqEl)) continue;
        const fs = parseFloat(getComputedStyle(eqEl).fontSize);
        if (!(fs >= 14)) {
          fontIssues.push(`Inspector equation "${eqEl.textContent.trim().slice(0, 40)}" fontSize=${fs}px (< 14px)`);
        }
      }

      // Primary reaction names in Steps & Made by
      for (const rxnEl of panel.querySelectorAll('ol li .font-mono, ul li .font-mono')) {
        if (!isVisible(rxnEl)) continue;
        if (rxnEl.textContent.trim().startsWith('EC ') || rxnEl.textContent.trim().startsWith('+')) continue;
        const fs = parseFloat(getComputedStyle(rxnEl).fontSize);
        if (!(fs >= 14)) {
          fontIssues.push(`Inspector reaction name "${rxnEl.textContent.trim()}" fontSize=${fs}px (< 14px)`);
        }
      }

      // Usage readout ("On X% of listed Paths")
      for (const div of panel.querySelectorAll('div')) {
        if (!isVisible(div) || !div.textContent.includes('listed Paths')) continue;
        if (div.querySelector('div')) continue; // leaf div only
        const fs = parseFloat(getComputedStyle(div).fontSize);
        if (!(fs >= 14)) {
          fontIssues.push(`Inspector usage "${div.textContent.trim()}" fontSize=${fs}px (< 14px)`);
        }
      }

      // Compound/reaction Chip & Used-by buttons (excluding Actions bar buttons)
      const actionLabels = new Set(['Isolate', 'SVG', 'Pin', 'Unpin', 'Copy steps']);
      for (const btn of panel.querySelectorAll('button')) {
        if (!isVisible(btn)) continue;
        const txt = btn.textContent.trim();
        if (!txt || btn.getAttribute('title') === 'Clear selection (Esc)' || actionLabels.has(txt)) continue;
        const fs = parseFloat(getComputedStyle(btn).fontSize);
        if (!(fs >= 14)) {
          fontIssues.push(`Inspector chip "${txt.slice(0, 30)}" fontSize=${fs}px (< 14px)`);
        }
      }
    }

    return { widthIssues, overlapIssues, fontIssues, clipIssues };
  }, { testId: panelTestId });

  assert(!result.error, `${contextLabel}: ${result.error}`);
  assert.deepEqual(result.widthIssues, [], `${contextLabel} width failure: ${result.widthIssues.join('; ')}`);
  assert.deepEqual(result.overlapIssues, [], `${contextLabel} overlap failure: ${result.overlapIssues.join('; ')}`);
  assert.deepEqual(result.fontIssues, [], `${contextLabel} fontSize failure: ${result.fontIssues.join('; ')}`);
  assert.deepEqual(result.clipIssues, [], `${contextLabel} horizontal clip failure: ${result.clipIssues.join('; ')}`);
}

async function exportNetworkSvgAndFit(page) {
  const settingsBtn = page.locator('button[title="Settings"]:visible');
  await settingsBtn.click();
  await sleep(350);
  await page.locator('button:has-text("Export & Import")').click();
  await sleep(250);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button[title="Export SVG"]').click(),
  ]);
  const svgText = await readDownloadText(download);
  await settingsBtn.click();
  await sleep(350);

  const canvas = page.locator('canvas:visible').first();
  const rect = await canvas.boundingBox();
  assert(rect, 'Reaction Network canvas bounding box missing');
  // Click neutral top-left corner to focus canvas and reset view with '0'
  await page.mouse.click(rect.x + 12, rect.y + 12);
  await page.keyboard.press('0');
  await sleep(700);

  const nodes = parseReactionNetworkSvg(svgText);
  assert(nodes.length > 0, 'Expected parsed nodes in Reaction Network SVG');
  const transform = computeNetworkResetTransform(nodes, rect.width, rect.height);
  return { nodes, rect, transform };
}

async function exportMapSvgAndFit(page) {
  const settingsBtn = page.locator('button[title="Settings"]:visible');
  await settingsBtn.click();
  await sleep(350);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button:has-text("Download SVG")').click(),
  ]);
  const svgText = await readDownloadText(download);
  await settingsBtn.click();
  await sleep(350);

  const canvas = page.locator('canvas:visible').first();
  const rect = await canvas.boundingBox();
  assert(rect, 'Metabolic Map canvas bounding box missing');
  await page.mouse.click(rect.x + 12, rect.y + 12);
  await page.keyboard.press('0');
  await sleep(700);

  const nodes = parseMetabolicMapSvg(svgText);
  assert(nodes.length > 0, 'Expected parsed nodes in Metabolic Map SVG');
  const transform = computeMapResetTransform(nodes, rect.width, rect.height);
  return { nodes, rect, transform };
}

async function assertKeggLinkAttributesAndClick(context, page, linkLocator, expectedUrlPrefix, panelLocator) {
  const href = await linkLocator.getAttribute('href');
  const target = await linkLocator.getAttribute('target');
  const rel = await linkLocator.getAttribute('rel');
  assert(href && href.startsWith(expectedUrlPrefix), `Expected href starting with ${expectedUrlPrefix}, got ${href}`);
  assert.equal(target, '_blank', `Expected target="_blank" on ${href}`);
  assert(rel && rel.includes('noopener') && rel.includes('noreferrer'), `Expected rel="noopener noreferrer" on ${href}, got ${rel}`);

  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    linkLocator.click(),
  ]);
  await popup.waitForLoadState('domcontentloaded');
  assert.equal(popup.url(), href, `Popup URL ${popup.url()} did not match href ${href}`);
  await popup.close();
  await sleep(150);
  assert(await panelLocator.isVisible(), 'Expected info panel to remain open after clicking KEGG link');
}

async function main() {
  const browser = await chromium.launch({ channel: CHANNEL, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, acceptDownloads: true });

  await context.addInitScript(() => {
    localStorage.setItem('nebula-tour-seen', 'true');
    localStorage.setItem('nebula-theme', 'nebula-light');
    localStorage.setItem('nebula-text-scale', '1');
  });

  // Google Fonts, favicon, and PDBe Molstar CDN offline-safe fallbacks (try live network first, fallback when offline)
  await context.route('https://fonts.googleapis.com/**', async (route) => {
    try {
      const resp = await route.fetch();
      if (resp.ok()) { await route.fulfill({ response: resp }); return; }
    } catch (_) {}
    await route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  });
  await context.route('https://fonts.gstatic.com/**', (route) => route.abort());
  await context.route('**/favicon.ico', async (route) => {
    try {
      const resp = await route.fetch();
      if (resp.status() !== 404) { await route.fulfill({ response: resp }); return; }
    } catch (_) {}
    await route.fulfill({ status: 204, body: '' });
  });
  await context.route('https://cdn.jsdelivr.net/npm/pdbe-molstar@3.3.0/build/pdbe-molstar.css', async (route) => {
    try {
      const resp = await route.fetch();
      if (resp.ok()) { await route.fulfill({ response: resp }); return; }
    } catch (_) {}
    await route.fulfill({ status: 200, contentType: 'text/css', body: OFFLINE_MOLSTAR_CSS });
  });
  await context.route('https://cdn.jsdelivr.net/npm/pdbe-molstar@3.3.0/build/pdbe-molstar-plugin.js', async (route) => {
    try {
      const resp = await route.fetch();
      if (resp.ok()) { await route.fulfill({ response: resp }); return; }
    } catch (_) {}
    await route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: OFFLINE_MOLSTAR_JS });
  });

  // Deterministic KEGG popup stub so clicking target="_blank" links never hits external network
  await context.route('https://www.kegg.jp/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body>OK ${route.request().url()}</body></html>`,
    });
  });

  // Deterministic AFDB API + minimal 4-residue mmCIF + mock pLDDT JSON
  await context.route('https://alphafold.ebi.ac.uk/api/prediction/*', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        entryId: 'AF-MOCK-F1',
        chainId: 'A',
        cifUrl: 'https://alphafold.ebi.ac.uk/files/mock-structure.cif',
        plddtDocUrl: 'https://alphafold.ebi.ac.uk/files/mock-plddt.json',
      }]),
    });
  });
  await context.route('https://alphafold.ebi.ac.uk/files/mock-structure.cif', (route) => {
    route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: MOCK_CIF });
  });
  await context.route('https://alphafold.ebi.ac.uk/files/mock-plddt.json', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        // Covers residues 1..4 plus ranges matching P33327 ECOD domains; overall mean = 70.0
        residueNumber: [1, 2, 3, 4, 40, 41, 120, 121, 420, 421, 720, 721],
        confidenceScore: [95, 85, 65, 35, 95, 91, 85, 79, 65, 59, 46, 40],
      }),
    });
  });

  // Pass through real backend /api/accession/*/domains when online, or provide deterministic fallback if sandbox blocks UniProt
  await context.route('**/api/accession/*/domains*', async (route) => {
    try {
      const response = await route.fetch();
      const json = await response.json();
      if (json && json.data) {
        await route.fulfill({ response, body: JSON.stringify(json) });
        return;
      }
    } catch (_) {}
    const url = new URL(route.request().url());
    const match = url.pathname.match(/\/api\/accession\/([^/]+)\/domains/);
    const acc = match ? match[1] : 'P33327';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          primary_accession: acc,
          uniprot_kb_id: `${acc}_MOCK`,
          organism_code: 'sce',
          organism_name: 'Saccharomyces cerevisiae',
          sequence_length: 1014,
          features: [
            { type: 'Active site', location: { start: 50, end: 50 }, description: 'Proton donor' },
            { type: 'Binding site', location: { start: 125, end: 125 }, description: 'NAD(+)' },
          ],
          domains: [
            {
              domain_id: 'nD1',
              f_id: 'a/b three-layered sandwiches.Rossmann-like.NAD(P)-binding.Rossmann.mock',
              family_id: '2003.1.1.1',
              ranges: [{ start: 36, end: 110 }],
              hierarchy: { A: 'a/b three-layered sandwiches', X: 'Rossmann-like', H: 'NAD(P)-binding', T: 'Rossmann', F: 'mock' },
            },
            {
              domain_id: 'nD2',
              f_id: 'alpha/beta.Flavodoxin-like.MockH.MockT.MockF',
              family_id: '2007.1.6.1',
              ranges: [{ start: 116, end: 135 }, { start: 176, end: 370 }],
              hierarchy: { A: 'alpha/beta', X: 'Flavodoxin-like', H: 'MockH', T: 'MockT', F: 'MockF' },
            },
          ],
        },
      }),
    });
  });

  // Deterministic PDB endpoint + mmCIF structure + guard against broken files.rcsb.org .bcif requests
  let mockEmptyPdb = false;
  let requested2C5qCif = false;
  const badRcsbBcifRequests = [];
  await context.route('**/api/accession/*/pdb', (route) => {
    const entries = mockEmptyPdb
      ? []
      : [{
          pdb_id: '2C5Q',
          resolution: 2.1,
          chain_count: 1,
          chains: 'A=1-4',
          method: 'X-ray',
          structure_url: 'https://files.rcsb.org/download/2C5Q.cif',
          bcif_url: '',
        }];
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        pdb_entries: entries,
        total: entries.length,
      }),
    });
  });
  await context.route('https://files.rcsb.org/download/2C5Q.cif', (route) => {
    requested2C5qCif = true;
    route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: MOCK_CIF });
  });
  await context.route('https://files.rcsb.org/download/*.bcif*', (route) => {
    badRcsbBcifRequests.push(route.request().url());
    route.abort();
  });

  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err?.stack || String(err));
  });

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-tour="dock-bar"]');
  await sleep(500);

  // =========================================================================
  // PART 1: R1 — Reaction Network (C00256: C#####, Z#####, R#####_r, R#####_p, EC)
  // =========================================================================
  console.log('[1/5] R1 Reaction Network (C00256)...');
  await searchCompound(page, 'C00256', '(R)-Lactate');
  await switchView(page, 'Reaction Network');
  await advanceAllGenerations(page);

  const rn1 = await exportNetworkSvgAndFit(page);
  const infoPanel = page.locator('[data-testid="node-info-panel"]:visible').first();

  const cNode = rn1.nodes.find((n) => n.kind === 'compound' && /^C\d{5}$/.test(n.id));
  const zNode = rn1.nodes.find((n) => n.kind === 'compound' && /^Z\d{5}$/.test(n.id));
  const rxnInNode = rn1.nodes.find((n) => n.kind === 'reaction-in' && /^R\d{5}/.test(n.id));
  const rxnOutNode = rn1.nodes.find((n) => n.kind === 'reaction-out' && /^R\d{5}/.test(n.id));
  const ecNode = rn1.nodes.find((n) => n.kind === 'ec');

  assert(cNode, 'Expected a KEGG compound node (C#####) in C00256 Reaction Network');
  assert(zNode, 'Expected a non-KEGG cofactor node (Z#####) in C00256 Reaction Network');
  assert(rxnInNode, 'Expected a KEGG reaction-in node in C00256 Reaction Network');
  assert(rxnOutNode, 'Expected a KEGG reaction-out node in C00256 Reaction Network');
  assert(ecNode, 'Expected an EC node in C00256 Reaction Network');

  // 1a. Compound C#####
  await clickWorldPoint(page, rn1.rect, rn1.transform, cNode.x, cNode.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Reaction Network compound ${cNode.id}`);
  for (const tid of ['quick-search-target', 'quick-search-source', 'quick-search-compounds']) {
    assert.equal(await infoPanel.locator(`[data-testid="${tid}"]`).count(), 1, `Expected ${tid} on Reaction Network compound ${cNode.id}`);
  }
  const cLink = infoPanel.locator(`a[href="https://www.kegg.jp/entry/${cNode.id}"]`).first();
  assert.equal(await cLink.count(), 1, `Expected KEGG link for compound ${cNode.id}`);
  await assertKeggLinkAttributesAndClick(context, page, cLink, `https://www.kegg.jp/entry/${cNode.id}`, infoPanel);

  // 1b. reaction-in R#####
  await clickWorldPoint(page, rn1.rect, rn1.transform, rxnInNode.x, rxnInNode.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Reaction Network reaction-in ${rxnInNode.id}`);
  assert((await infoPanel.innerText()).includes('REACTION (IN)'), 'Expected Reaction (in) card header');
  assert.equal(await infoPanel.locator('[data-testid="quick-search-reaction"]').count(), 1, `Expected quick-search-reaction on ${rxnInNode.id}`);
  const rInCode = rxnInNode.id.match(/^(R\d{5})/)[1];
  const rInLink = infoPanel.locator(`a[href="https://www.kegg.jp/entry/${rInCode}"]`).first();
  assert.equal(await rInLink.count(), 1, `Expected KEGG link for reaction-in ${rxnInNode.id}`);
  await assertKeggLinkAttributesAndClick(context, page, rInLink, `https://www.kegg.jp/entry/${rInCode}`, infoPanel);

  // 1c. reaction-out R#####
  await clickWorldPoint(page, rn1.rect, rn1.transform, rxnOutNode.x, rxnOutNode.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Reaction Network reaction-out ${rxnOutNode.id}`);
  assert((await infoPanel.innerText()).includes('REACTION (OUT)'), 'Expected Reaction (out) card header');
  assert.equal(await infoPanel.locator('[data-testid="quick-search-reaction"]').count(), 1, `Expected quick-search-reaction on ${rxnOutNode.id}`);
  const rOutCode = rxnOutNode.id.match(/^(R\d{5})/)[1];
  const rOutLink = infoPanel.locator(`a[href="https://www.kegg.jp/entry/${rOutCode}"]`).first();
  assert.equal(await rOutLink.count(), 1, `Expected KEGG link for reaction-out ${rxnOutNode.id}`);

  // 1d. EC node -> KEGG link + quick-search-ec + quick-open-protein-viewer
  await clickWorldPoint(page, rn1.rect, rn1.transform, ecNode.x, ecNode.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Reaction Network EC ${ecNode.id}`);
  const ecLink = infoPanel.locator('a[href^="https://www.kegg.jp/entry/"]').first();
  assert.equal(await ecLink.count(), 1, `Expected KEGG link for EC node ${ecNode.id}`);
  const ecHref = await ecLink.getAttribute('href');
  assert(/^https:\/\/www\.kegg\.jp\/entry\/\d+(?:\.\d+){3}$/.test(ecHref), `Invalid EC KEGG href: ${ecHref}`);
  assert.equal(await infoPanel.locator('[data-testid="quick-search-ec"]').count(), 1, `Expected quick-search-ec on EC node ${ecNode.id}`);
  const openPvBtn = infoPanel.locator('[data-testid="quick-open-protein-viewer"]');
  assert.equal(await openPvBtn.count(), 1, `Expected quick-open-protein-viewer on EC node ${ecNode.id}`);
  await openPvBtn.click();
  await page.locator('div[role="dialog"]').waitFor({ state: 'visible', timeout: 30000 });
  await page.keyboard.press('Escape');
  await page.locator('div[role="dialog"]').waitFor({ state: 'hidden', timeout: 10000 });
  await sleep(250);

  // 1e. Non-KEGG Z##### node -> zero kegg.jp/entry/ links
  await clickWorldPoint(page, rn1.rect, rn1.transform, zNode.x, zNode.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Reaction Network non-KEGG ${zNode.id}`);
  assert((await infoPanel.innerText()).includes(zNode.id), `Expected Z node ${zNode.id} card`);
  assert.equal(await infoPanel.locator('a[href*="kegg.jp/entry/"]').count(), 0, `Expected ZERO KEGG links on ${zNode.id}`);

  // =========================================================================
  // PART 2: R1 — Metabolic Map (C00256: C##### + ReactionsList + Z#####)
  // =========================================================================
  console.log('[2/5] R1 Metabolic Map (C00256)...');
  await switchView(page, 'Metabolic Map');
  const mm1 = await exportMapSvgAndFit(page);
  const mmC = mm1.nodes.find((n) => /^C\d{5}$/.test(n.id));
  const mmZ = mm1.nodes.find((n) => /^Z\d{5}$/.test(n.id));
  assert(mmC, 'Expected a KEGG C##### node in Metabolic Map');

  await clickWorldPoint(page, mm1.rect, mm1.transform, mmC.x, mmC.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Metabolic Map compound ${mmC.id}`);
  for (const tid of ['quick-search-target', 'quick-search-source', 'quick-search-compounds']) {
    assert.equal(await infoPanel.locator(`[data-testid="${tid}"]`).count(), 1, `Expected ${tid} on Metabolic Map compound ${mmC.id}`);
  }
  const mmCLink = infoPanel.locator(`a[href="https://www.kegg.jp/entry/${mmC.id}"]`).first();
  assert.equal(await mmCLink.count(), 1, `Expected KEGG compound link in Metabolic Map for ${mmC.id}`);
  await assertKeggLinkAttributesAndClick(context, page, mmCLink, `https://www.kegg.jp/entry/${mmC.id}`, infoPanel);

  // Verify ReactionsList renders clickable KEGG reaction links (R#####)
  const mmRxnLinks = infoPanel.locator('a[href^="https://www.kegg.jp/entry/R"]');
  assert((await mmRxnLinks.count()) >= 1, 'Expected clickable KEGG reaction link(s) in ReactionsList');

  if (mmZ) {
    await clickWorldPoint(page, mm1.rect, mm1.transform, mmZ.x, mmZ.y);
    await infoPanel.waitFor({ state: 'visible' });
    await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Metabolic Map non-KEGG ${mmZ.id}`);
    assert.equal(
      await infoPanel.locator(`a[href*="kegg.jp/entry/${mmZ.id}"]`).count(),
      0,
      `Expected no KEGG link for Z compound ${mmZ.id}`,
    );
  }

  // =========================================================================
  // PART 3: R1 — Path Finder (C00256: SVG compound & reaction -> Inspector)
  // =========================================================================
  console.log('[3/5] R1 Path Finder (C00256)...');
  await switchView(page, 'Path Finder');
  await page.waitForSelector('#pathway-explorer-root svg g');
  await sleep(600);

  const inspector = page.locator('#pathway-explorer-root [data-testid="pathway-inspector"]');
  // Find & click a KEGG compound circle group
  const compoundGroups = page.locator('#pathway-explorer-root svg g:has(> circle)');
  const cCount = await compoundGroups.count();
  assert(cCount > 0, 'Expected compound SVG groups in Path Finder');
  let foundKeggCompoundInspector = false;
  for (let i = 0; i < Math.min(cCount, 12); i += 1) {
    await compoundGroups.nth(i).click({ force: true });
    await sleep(250);
    if (await inspector.isVisible()) {
      const link = inspector.locator('a[href^="https://www.kegg.jp/entry/C"]');
      if ((await link.count()) > 0) {
        await verifyR1PanelReadabilityAndGeometry(page, 'pathway-inspector', 'Path Finder compound Inspector');
        for (const tid of ['quick-search-target', 'quick-search-source', 'quick-search-compounds']) {
          assert.equal(await inspector.locator(`[data-testid="${tid}"]`).count(), 1, `Expected ${tid} in Path Finder compound Inspector`);
        }
        await assertKeggLinkAttributesAndClick(context, page, link.first(), 'https://www.kegg.jp/entry/C', inspector);
        foundKeggCompoundInspector = true;
        break;
      }
    }
  }
  assert(foundKeggCompoundInspector, 'Expected Inspector to open with clickable KEGG compound link in Path Finder');

  // Find & click a KEGG reaction square group (hit rect width="24" height="24")
  const reactionGroups = page.locator('#pathway-explorer-root svg g:has(> rect[width="24"][height="24"])');
  const rCount = await reactionGroups.count();
  assert(rCount > 0, 'Expected reaction SVG groups in Path Finder');
  let foundKeggReactionInspector = false;
  for (let i = 0; i < Math.min(rCount, 12); i += 1) {
    await reactionGroups.nth(i).click({ force: true });
    await sleep(250);
    if (await inspector.isVisible()) {
      const rLink = inspector.locator('a[href^="https://www.kegg.jp/entry/R"]');
      if ((await rLink.count()) > 0) {
        await verifyR1PanelReadabilityAndGeometry(page, 'pathway-inspector', 'Path Finder reaction Inspector');
        assert.equal(await inspector.locator('[data-testid="quick-search-reaction"]').count(), 1, 'Expected quick-search-reaction in Path Finder reaction Inspector');
        await assertKeggLinkAttributesAndClick(context, page, rLink.first(), 'https://www.kegg.jp/entry/R', inspector);
        const ecLinks = inspector.locator('a[href^="https://www.kegg.jp/entry/"]');
        const hrefs = await ecLinks.evaluateAll((els) => els.map((e) => e.getAttribute('href')));
        const hasValidEc = hrefs.some((h) => /^https:\/\/www\.kegg\.jp\/entry\/\d+(?:\.\d+){3}$/.test(h || ''));
        assert(hasValidEc || hrefs.length >= 1, `Expected valid KEGG reaction/EC links in Inspector, got ${JSON.stringify(hrefs)}`);
        foundKeggReactionInspector = true;
        break;
      }
    }
  }
  assert(foundKeggReactionInspector, 'Expected Inspector to open with clickable KEGG reaction link in Path Finder');

  // Execute quick-search-reaction from Path Finder Inspector (must switch view out of 'tree' cleanly)
  await inspector.locator('[data-testid="quick-search-reaction"]').click();
  await page.waitForFunction(() => !document.body.innerText.includes('Tracing paths'), null, { timeout: 60000 });
  await sleep(600);
  assert.equal(await page.locator('#pathway-explorer-root').count(), 0, 'Expected quick-search-reaction to leave Path Finder view cleanly');
  assert(await page.locator('[data-tour="view-switcher"]').isVisible(), 'Expected view-switcher visible after quick-search-reaction');

  // =========================================================================
  // PART 4: R1 — Non-KEGG RZ_# reaction suppression (Z00070 Copper)
  // =========================================================================
  console.log('[4/5] R1 Non-KEGG RZ_# suppression (Z00070)...');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-tour="dock-bar"]');
  await sleep(400);
  await searchCompoundsSet(page, 'Z00070', 'Copper');
  await switchView(page, 'Reaction Network');
  await advanceAllGenerations(page);

  const rnZ = await exportNetworkSvgAndFit(page);
  const rzNode = rnZ.nodes.find((n) => /^RZ_/.test(n.id));
  const z70Node = rnZ.nodes.find((n) => n.id === 'Z00070');
  assert(rzNode, 'Expected RZ_# reaction node in Z00070 Reaction Network');
  assert(z70Node, 'Expected Z00070 compound node in Z00070 Reaction Network');

  await clickWorldPoint(page, rnZ.rect, rnZ.transform, rzNode.x, rzNode.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', `Reaction Network RZ_# ${rzNode.id}`);
  assert((await infoPanel.innerText()).includes('RZ_'), 'Expected RZ_ reaction card');
  assert.equal(await infoPanel.locator('a[href*="kegg.jp/entry/"]').count(), 0, `Expected ZERO KEGG links on ${rzNode.id}`);
  assert.equal(await infoPanel.locator('[data-testid="quick-search-reaction"]').count(), 0, `Expected ZERO quick-search-reaction buttons on synthetic ${rzNode.id}`);

  // Also check Z00070 in Metabolic Map -> zero links in NodeCard & ReactionsList (RZ_515 suppressed),
  // while valid Z00070 compound quick-search executes cleanly
  await switchView(page, 'Metabolic Map');
  const mmZ70 = await exportMapSvgAndFit(page);
  const mapZ70Node = mmZ70.nodes.find((n) => n.id === 'Z00070');
  assert(mapZ70Node, 'Expected Z00070 in Metabolic Map');
  await clickWorldPoint(page, mmZ70.rect, mmZ70.transform, mapZ70Node.x, mapZ70Node.y);
  await infoPanel.waitFor({ state: 'visible' });
  await verifyR1PanelReadabilityAndGeometry(page, 'node-info-panel', 'Metabolic Map Z00070');
  assert.equal(await infoPanel.locator('a[href*="kegg.jp/entry/"]').count(), 0, 'Expected ZERO KEGG links for Z00070 + RZ_515 in Metabolic Map');
  const zCompoundsBtn = infoPanel.locator('[data-testid="quick-search-compounds"]');
  assert.equal(await zCompoundsBtn.count(), 1, 'Expected quick-search-compounds on Z00070');
  await zCompoundsBtn.click();
  await page.waitForFunction(() => !document.body.innerText.includes('Tracing paths'), null, { timeout: 60000 });
  await sleep(600);
  assert(await page.locator('[data-tour="view-switcher"]').isVisible(), 'Expected valid search results after clicking quick-search-compounds');

  // =========================================================================
  // PART 5: R2 / 1.3 & 1.4 — PDB-first default -> AFDB pLDDT (overall + per-domain) -> PDB toggle -> AFDB fallback
  // =========================================================================
  console.log('[5/5] R2 PDB-first & pLDDT Representation (Protein Domain Viewer)...');
  requested2C5qCif = false;
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-tour="dock-bar"]');
  await sleep(400);
  await searchCompound(page, 'C00025', 'L-Glutamate');
  await switchView(page, 'Metabolome Records');
  await page.waitForSelector('tbody tr');

  const ecBtn = page.locator('tbody button:has-text("1.4.1.2")');
  const targetEcBtn = (await ecBtn.count()) ? ecBtn.first() : page.locator('tbody button.text-nfo').first();
  await targetEcBtn.click();
  const dialog = page.locator('div[role="dialog"]');
  await dialog.waitFor({ state: 'visible', timeout: 60000 });

  // 5a. PDB-first default when /api/accession/*/pdb returns 2C5Q
  const pdbSelect = dialog.locator('select:has(option[value="2C5Q"])');
  await pdbSelect.waitFor({ state: 'visible', timeout: 30000 });
  const colorSelect = dialog.locator('select:has(option[value="plddt"])');
  assert.equal(await colorSelect.count(), 0, 'Expected Color by -> pLDDT select to be hidden while PDB mode is active');
  assert.equal(await dialog.locator('[data-testid="plddt-average"]').count(), 0, 'Expected overall pLDDT pill hidden in PDB mode');
  assert.equal(await dialog.locator('[data-testid^="domain-plddt-"]').count(), 0, 'Expected per-domain pLDDT badges hidden in PDB mode');

  const pdbSelectCheck = await page.evaluate(() => {
    const sel = document.querySelector('div[role="dialog"] select option[value="2C5Q"]')?.closest('select');
    if (!sel) return { error: 'Missing PDB select' };
    const fs = parseFloat(getComputedStyle(sel).fontSize);
    return { fontSize: fs, clipped: sel.scrollWidth > sel.clientWidth + 1 };
  });
  assert(!pdbSelectCheck.error, pdbSelectCheck.error);
  assert(pdbSelectCheck.fontSize >= 14, `Expected PDB select fontSize >= 14px, got ${pdbSelectCheck.fontSize}px`);
  assert(!pdbSelectCheck.clipped, 'Expected PDB select not to clip horizontally');

  await page.waitForFunction(
    () => !!document.querySelector('div[role="dialog"] .msp-plugin canvas') &&
          !document.querySelector('div[role="dialog"]')?.textContent?.includes('Loading 3D structure...'),
    null,
    { timeout: 30000 },
  );
  assert(requested2C5qCif, 'Expected PDB mode to fetch https://files.rcsb.org/download/2C5Q.cif');
  assert.equal(await dialog.locator('text=Failed to load structure').count(), 0, 'Expected PDB structure to load without error');
  assert.deepEqual(badRcsbBcifRequests, [], `Unexpected requests to files.rcsb.org/*.bcif*: ${badRcsbBcifRequests.join(', ')}`);

  // 5b. Click AFDB toggle -> verify per-domain Avg pLDDT badges + Color by -> pLDDT confidence
  const afdbBtn = dialog.locator('button', { hasText: /^AFDB$/ });
  await afdbBtn.waitFor({ state: 'visible', timeout: 10000 });
  await afdbBtn.click();

  await colorSelect.waitFor({ state: 'visible', timeout: 30000 });
  // Per-domain pLDDT badges load automatically in AFDB mode even when colorMode === 'domains'
  await page.waitForFunction(() => {
    const badges = Array.from(document.querySelectorAll('div[role="dialog"] [data-testid^="domain-plddt-"]'));
    return badges.length > 0 && badges.some((el) => /Avg pLDDT:\s*\d+\.\d/.test(el.textContent || ''));
  }, null, { timeout: 30000 });

  await colorSelect.selectOption('plddt');

  const legend = dialog.locator('[aria-label="pLDDT confidence legend"]');
  const avgChip = dialog.locator('[data-testid="plddt-average"]');
  await legend.waitFor({ state: 'visible', timeout: 15000 });
  await avgChip.waitFor({ state: 'visible', timeout: 15000 });

  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="plddt-average"]');
    return el && el.textContent && el.textContent.includes('70.0');
  }, null, { timeout: 30000 });

  const legendText = await legend.innerText();
  for (const band of ['Very high (≥90)', 'Confident (70–<90)', 'Low (50–<70)', 'Very low (<50)']) {
    assert(legendText.includes(band), `Missing pLDDT band "${band}" in legend: ${legendText}`);
  }
  assert((await avgChip.innerText()).includes('70.0'), `Expected avg 70.0, got ${await avgChip.innerText()}`);

  // Toggle pLDDT -> Domain coloring -> pLDDT and verify 70.0 and domain badges are preserved
  await colorSelect.selectOption('domains');
  await legend.waitFor({ state: 'hidden', timeout: 5000 });
  assert((await dialog.locator('[data-testid^="domain-plddt-"]').count()) > 0, 'Expected per-domain pLDDT badges to stay visible in AFDB domains mode');
  await colorSelect.selectOption('plddt');
  await legend.waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="plddt-average"]');
    return el && el.textContent && el.textContent.includes('70.0');
  }, null, { timeout: 10000 });

  // Font-size & geometry verification at desktop (1440x860) and narrow (800x700)
  for (const vp of [{ width: 1440, height: 860 }, { width: 800, height: 700 }]) {
    await page.setViewportSize(vp);
    await sleep(300);

    const check = await page.evaluate(() => {
      const dlg = document.querySelector('div[role="dialog"]');
      const legendEl = dlg?.querySelector('[aria-label="pLDDT confidence legend"]');
      const avgEl = dlg?.querySelector('[data-testid="plddt-average"]');
      const domainBadges = dlg ? Array.from(dlg.querySelectorAll('[data-testid^="domain-plddt-"]')) : [];
      const selectEl = dlg?.querySelector('select option[value="plddt"]')?.closest('select');
      const labelEl = selectEl?.closest('label');
      const afdbBtnEl = dlg ? Array.from(dlg.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'AFDB') : null;
      const pdbBtnEl = dlg ? Array.from(dlg.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'PDB') : null;
      const h3El = dlg ? Array.from(dlg.querySelectorAll('h3')).find((h) => h.textContent?.trim() === '3D Structure') : null;

      if (!dlg || !legendEl || !avgEl || domainBadges.length === 0 || !selectEl || !labelEl || !afdbBtnEl || !pdbBtnEl || !h3El) {
        return { error: 'Missing pLDDT / per-domain badge / 3D Structure DOM elements' };
      }

      const largeReadoutElements = [
        { name: 'legendContainer', el: legendEl, minFs: 15 },
        { name: 'avgChip', el: avgEl, minFs: 15 },
        ...Array.from(legendEl.children).map((el, idx) => ({ name: `legendChild_${idx}`, el, minFs: 15 })),
        ...Array.from(avgEl.querySelectorAll('span')).map((el, idx) => ({ name: `avgSpan_${idx}`, el, minFs: 15 })),
        ...domainBadges.map((el, idx) => ({ name: `domainPlddt_${idx}`, el, minFs: 12 })),
        { name: 'colorByLabel', el: labelEl, minFs: 14 },
        { name: 'colorBySelect', el: selectEl, minFs: 14 },
        { name: 'afdbBtn', el: afdbBtnEl, minFs: 14 },
        { name: 'pdbBtn', el: pdbBtnEl, minFs: 14 },
        { name: 'structureHeading', el: h3El, minFs: 14 },
      ];

      const isVisible = (el) => {
        if (!el || el.closest('.sr-only')) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const hasDirectText = (el) => Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0,
      );

      const fontIssues = [];
      const clipIssues = [];

      for (const { name, el, minFs } of largeReadoutElements) {
        const cs = getComputedStyle(el);
        const fs = parseFloat(cs.fontSize);
        if (!(fs >= minFs)) fontIssues.push(`${name}: fontSize=${fs}px (expected >= ${minFs}px)`);
        if (cs.display !== 'inline') {
          if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
            clipIssues.push(`${name}: scroll=${el.scrollWidth}x${el.scrollHeight} > client=${el.clientWidth}x${el.clientHeight}`);
          }
        }
      }

      // Check all visible NEBULA dialog text (excluding third-party Mol* .msp-plugin internals) >= 12px & non-clipped
      for (const el of dlg.querySelectorAll('*')) {
        if (el.closest('.msp-plugin') || !isVisible(el)) continue;
        const cs = getComputedStyle(el);
        if (hasDirectText(el)) {
          const fs = parseFloat(cs.fontSize);
          if (!(fs >= 12)) {
            fontIssues.push(`dialogText "${el.textContent.trim().slice(0, 40)}": fontSize=${fs}px (< 12px)`);
          }
          if (cs.display !== 'inline') {
            const overflowYClipped = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
            if (el.scrollWidth > el.clientWidth + 1 || (overflowYClipped && el.scrollHeight > el.clientHeight + 1)) {
              clipIssues.push(
                `dialogText "${el.textContent.trim().slice(0, 40)}": scroll=${el.scrollWidth}x${el.scrollHeight} > client=${el.clientWidth}x${el.clientHeight}`,
              );
            }
          }
        }
      }

      const overlapIssues = [];
      const checkPairwiseOverlap = (items) => {
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) {
            const a = items[i].rect;
            const b = items[j].rect;
            const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (overlapX > 0.5 && overlapY > 0.5) {
              overlapIssues.push(`${items[i].label} overlaps ${items[j].label} (${overlapX.toFixed(1)}x${overlapY.toFixed(1)})`);
            }
          }
        }
      };

      const legendItems = Array.from(legendEl.children).map((el, idx) => ({
        label: el.textContent?.trim() || `legendChild_${idx}`,
        rect: el.getBoundingClientRect(),
      }));
      checkPairwiseOverlap(legendItems);

      checkPairwiseOverlap([
        { label: '3D Structure h3', rect: h3El.getBoundingClientRect() },
        { label: 'Color by label', rect: labelEl.getBoundingClientRect() },
        { label: 'AFDB button', rect: afdbBtnEl.getBoundingClientRect() },
        { label: 'PDB button', rect: pdbBtnEl.getBoundingClientRect() },
        { label: 'pLDDT legend', rect: legendEl.getBoundingClientRect() },
      ]);

      return { fontIssues, clipIssues, overlapIssues };
    });

    assert(!check.error, `${vp.width}x${vp.height}: ${check.error}`);
    assert.deepEqual(check.fontIssues, [], `Font size failure at ${vp.width}x${vp.height}: ${check.fontIssues.join('; ')}`);
    assert.deepEqual(check.clipIssues, [], `Clipping failure at ${vp.width}x${vp.height}: ${check.clipIssues.join('; ')}`);
    assert.deepEqual(check.overlapIssues, [], `Overlap failure at ${vp.width}x${vp.height}: ${check.overlapIssues.join('; ')}`);
  }

  // 5c. Toggle back from AFDB -> PDB and verify PDB reloads cleanly & pLDDT controls hide
  await page.setViewportSize({ width: 1440, height: 860 });
  const pdbBtn = dialog.locator('button', { hasText: /^PDB$/ });
  await pdbBtn.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => {
    const btn = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent?.trim() === 'PDB');
    return btn && !btn.disabled;
  }, null, { timeout: 15000 });
  await pdbBtn.click();

  await pdbSelect.waitFor({ state: 'visible', timeout: 15000 });
  assert.equal(await colorSelect.count(), 0, 'Expected Color by -> pLDDT select hidden after toggling back to PDB');
  assert.equal(await dialog.locator('[data-testid="plddt-average"]').count(), 0, 'Expected overall pLDDT pill hidden after toggling back to PDB');
  assert.equal(await dialog.locator('[data-testid^="domain-plddt-"]').count(), 0, 'Expected domain pLDDT badges hidden after toggling back to PDB');
  await page.waitForFunction(
    () => !document.querySelector('div[role="dialog"]')?.textContent?.includes('Loading 3D structure...'),
    null,
    { timeout: 30000 },
  );
  assert.equal(await dialog.locator('text=Failed to load structure').count(), 0, 'Expected PDB structure to reload without error');

  // 5d. Fallback to AFDB when /api/accession/*/pdb returns entries: []
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  mockEmptyPdb = true;
  await targetEcBtn.click();
  await dialog.waitFor({ state: 'visible', timeout: 30000 });
  await colorSelect.waitFor({ state: 'visible', timeout: 30000 });
  assert.equal(await pdbSelect.count(), 0, 'Expected no PDB select when pdb_entries is empty');
  assert(await pdbBtn.isDisabled(), 'Expected PDB button to be disabled when pdb_entries is empty');
  await page.waitForFunction(() => {
    const badges = Array.from(document.querySelectorAll('div[role="dialog"] [data-testid^="domain-plddt-"]'));
    return badges.length > 0;
  }, null, { timeout: 30000 });

  assert.deepEqual(consoleErrors, [], `Console errors observed: ${consoleErrors.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `Page errors observed: ${pageErrors.join(' | ')}`);

  await browser.close();
  console.log('ALL E2E ACCEPTANCE CHECKS PASSED');
}

main().catch((err) => {
  console.error('E2E VERIFICATION FAILED:', err);
  process.exit(1);
});
