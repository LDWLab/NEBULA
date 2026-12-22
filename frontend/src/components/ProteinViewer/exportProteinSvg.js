import { PLDDT_COLORS, formatAveragePlddt, getPlddtBand } from '../MolstarViewer/plddt.js';

const DOMAIN_COLORS = {
  nD1: '#90cdf4', nD2: '#9ae6b4', nD3: '#fbd38d', nD4: '#f687b3',
  nD5: '#b794f4', nD6: '#76e4f7', nD7: '#feb2b2', nD8: '#e9d8fd',
  nD9: '#fbb6ce', nD10: '#c6f6d5',
};

const getSvgDomainColor = (id) => DOMAIN_COLORS[id] || '#a0aec0';

export const svgEsc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const getDomainHierarchyLevels = (domain) => {
  if (domain?.hierarchy && typeof domain.hierarchy === 'object') {
    return [
      { badge: 'A', label: domain.hierarchy.A || 'N/A' },
      { badge: 'X', label: domain.hierarchy.X || 'N/A' },
      { badge: 'H', label: domain.hierarchy.H || 'N/A' },
      { badge: 'T', label: domain.hierarchy.T || 'N/A' },
      { badge: 'F', label: domain.hierarchy.F || 'N/A' },
    ];
  }
  const hierarchy = domain?.f_id?.split('.') || [];
  return [
    { badge: 'A', label: hierarchy[0] || 'N/A' },
    { badge: 'X', label: hierarchy[1] || 'N/A' },
    { badge: 'H', label: hierarchy[2] || 'N/A' },
    { badge: 'T', label: hierarchy[3] || 'N/A' },
    { badge: 'F', label: hierarchy.slice(4).join('.') || 'N/A' },
  ];
};

const FONT = 'Arial, Helvetica, sans-serif';
const MONO = "'Courier New', Courier, monospace";

/**
 * Generates a near-square landscape (W > H) SVG combining the protein header,
 * 1D sequence & domain architecture bar, ECOD domain cards, and the live 3D
 * structure snapshot captured at its exact current orientation.
 */
export function generateProteinSVG(proteinData, ecNumber, options = {}) {
  const {
    snapshot = null,
    structureSource = 'afdb',
    pdbEntry = null,
    colorMode = 'domains',
    plddtState = null,
  } = options;

  const features = proteinData?.features || [];
  const bindingSites = features.filter((f) => (f.type || '').toLowerCase() !== 'active site');
  const activeSites = features.filter((f) => (f.type || '').toLowerCase() === 'active site');
  const rawDomains = proteinData?.domains || [];

  // Sort unique domain cards by earliest range start (mirrors live DomainGrid)
  const sortedDomains = [...rawDomains]
    .filter((d) => d?.ranges?.some((r) => r && typeof r.start === 'number'))
    .map((d) => ({
      ...d,
      ranges: [...d.ranges]
        .filter((r) => r && typeof r.start === 'number')
        .sort((a, b) => a.start - b.start),
    }))
    .sort((a, b) => a.ranges[0].start - b.ranges[0].start);

  // Sequence bounds (include sequence_length, domains, and features)
  let maxPos = Number(proteinData?.sequence_length || proteinData?.sequence?.length || 0);
  sortedDomains.forEach((d) =>
    d.ranges.forEach((r) => {
      if (typeof r.end === 'number') maxPos = Math.max(maxPos, r.end);
    })
  );
  features.forEach((f) => {
    if (typeof f?.location?.end === 'number') maxPos = Math.max(maxPos, f.location.end);
  });
  const minPos = 1;
  if (maxPos <= 1) maxPos = 1000;

  // ── Layout geometry: near-square with W > H ─────────────────
  const PAD = 36;
  const COL_GAP = 24;
  const CARD_GAP = 14;
  const CARD_H = 222;

  const nDomains = sortedDomains.length;
  const domCols = nDomains >= 4 ? 2 : 1;
  const cardW = domCols === 2 ? 276 : 350;
  const leftColW = domCols * cardW + (domCols - 1) * CARD_GAP;
  const domRows = Math.max(1, Math.ceil(nDomains / domCols));
  const cardsTotalH = nDomains > 0 ? domRows * CARD_H + (domRows - 1) * CARD_GAP : 160;

  const showPlddtLegend = structureSource === 'afdb' && colorMode === 'plddt';
  const plddtFooterH = showPlddtLegend ? 38 : 0;

  // Estimate wrapped legend height before finalizing H/W
  const seenIds = new Set();
  const uniqueDomains = sortedDomains.filter((d) => {
    if (seenIds.has(d.domain_id)) return false;
    seenIds.add(d.domain_id);
    return true;
  });
  const legendItems = [
    ...uniqueDomains.map((d) => ({
      kind: 'domain',
      id: d.domain_id,
      color: getSvgDomainColor(d.domain_id),
      width: d.domain_id.length * 7.5 + 34,
    })),
    { kind: 'binding', label: 'Binding Site', width: 118 },
    ...(activeSites.length > 0 ? [{ kind: 'active', label: 'Active Site (catalytic)', width: 175 }] : []),
  ];

  const headerH = 92;
  const seqTitleH = 26;
  const barPanelH = 152;
  const sectionTitleH = 30;
  const minRightW = 450;
  const minW = 2 * PAD + leftColW + COL_GAP + minRightW;

  // Compute legend row count using conservative minimum width first, refine after W is fixed
  const measureLegendRows = (availW) => {
    let rows = 1;
    let cx = 0;
    legendItems.forEach((it) => {
      if (cx > 0 && cx + it.width > availW) {
        rows += 1;
        cx = 0;
      }
      cx += it.width;
    });
    return rows;
  };

  let legendRows = measureLegendRows(minW - 2 * PAD);
  let legendH = legendRows * 22;
  let bodyY = headerH + 20 + seqTitleH + barPanelH + 14 + legendH + 18;
  let bodyContentH = Math.max(440 + plddtFooterH, cardsTotalH);
  let totalH = bodyY + sectionTitleH + bodyContentH + PAD;

  // Near-square width with strictly W > H (target ~1.10 ratio)
  let W = Math.max(minW, Math.ceil(totalH * 1.10));

  // Re-evaluate legend rows at actual W
  legendRows = measureLegendRows(W - 2 * PAD);
  legendH = legendRows * 22;
  bodyY = headerH + 20 + seqTitleH + barPanelH + 14 + legendH + 18;
  totalH = bodyY + sectionTitleH + bodyContentH + PAD;

  // If minW made the SVG noticeably wider than near-square, expand the 3D panel height modestly
  if (W / totalH > 1.22) {
    const desiredH = Math.ceil(W / 1.14);
    const extraH = Math.max(0, desiredH - totalH);
    bodyContentH += extraH;
    totalH += extraH;
  }

  // Final guarantee: strictly W > H
  if (W <= totalH) {
    W = Math.ceil(totalH * 1.08);
  }

  const vizW = W - 2 * PAD;
  const rightColX = PAD + leftColW + COL_GAP;
  const rightColW = W - PAD - rightColX;
  const sc = vizW / Math.max(maxPos - minPos, 1);
  const getX = (pos) => PAD + (pos - minPos) * sc;

  const parts = [];
  const defs = [];

  // ── HEADER ──────────────────────────────────────────────────
  parts.push(`<rect x="0" y="0" width="${W}" height="${headerH}" fill="#f1f5f9"/>`);
  parts.push(`<line x1="0" y1="${headerH}" x2="${W}" y2="${headerH}" stroke="#cbd5e1" stroke-width="1.5"/>`);

  const ecTitle = `EC ${ecNumber ?? ''}`;
  parts.push(
    `<text x="${PAD}" y="38" font-family="${FONT}" font-size="23" font-weight="700" fill="#0f172a">${svgEsc(ecTitle)}</text>`
  );

  const badgeX = PAD + ecTitle.length * 13.4 + 12;
  parts.push(`<rect x="${badgeX}" y="20" width="88" height="22" fill="#dbeafe" rx="6"/>`);
  parts.push(
    `<text x="${badgeX + 44}" y="35" font-family="${FONT}" font-size="11.5" font-weight="600" fill="#1d4ed8" text-anchor="middle">Protein View</text>`
  );

  // Structure source badge on top-right of header
  const sourceLabel =
    structureSource === 'pdb' && pdbEntry?.pdb_id
      ? `PDB ${pdbEntry.pdb_id}${typeof pdbEntry.resolution === 'number' ? ` · ${pdbEntry.resolution.toFixed(2)} Å` : ''}`
      : structureSource === 'pdb'
        ? 'PDB'
        : 'AlphaFold DB';
  const sourcePillW = Math.max(94, sourceLabel.length * 6.8 + 22);
  parts.push(
    `<rect x="${W - PAD - sourcePillW}" y="20" width="${sourcePillW}" height="22" fill="#e0e7ff" rx="6"/>`
  );
  parts.push(
    `<text x="${W - PAD - sourcePillW / 2}" y="35" font-family="${FONT}" font-size="11" font-weight="600" fill="#3730a3" text-anchor="middle">${svgEsc(sourceLabel)}</text>`
  );

  // Stats row
  const lengthVal = proteinData?.sequence_length || proteinData?.sequence?.length || maxPos;
  const organismVal = proteinData?.organism_code
    ? proteinData.organism_code.toUpperCase()
    : (proteinData?.organism_name || 'N/A');
  const stats = [
    ['Accession', proteinData?.primary_accession || 'N/A'],
    ['Organism', organismVal],
    ['Length', String(lengthVal)],
    ['Features', String(features.length)],
    ['Domains', String(sortedDomains.length)],
  ];
  const statStep = Math.min(180, Math.floor(vizW / stats.length));
  stats.forEach(([label, val], i) => {
    parts.push(
      `<text x="${PAD + i * statStep}" y="70" font-family="${FONT}" font-size="12.5" fill="#64748b">${svgEsc(label)}: <tspan font-weight="600" fill="#334155">${svgEsc(val)}</tspan></text>`
    );
  });

  // ── 1D SEQUENCE & DOMAIN ARCHITECTURE ───────────────────────
  let y = headerH + 20;
  parts.push(
    `<text x="${PAD}" y="${y + 16}" font-family="${FONT}" font-size="14.5" font-weight="700" fill="#0f172a">Sequence &amp; Domain Architecture</text>`
  );
  y += seqTitleH;

  parts.push(
    `<rect x="${PAD - 12}" y="${y}" width="${vizW + 24}" height="${barPanelH}" fill="#ffffff" rx="10" stroke="#e2e8f0" stroke-width="1.5"/>`
  );

  const barY = y + 88;
  parts.push(`<rect x="${PAD}" y="${barY}" width="${vizW}" height="4" fill="#cbd5e1" rx="2"/>`);

  sortedDomains.forEach((domain) => {
    const color = getSvgDomainColor(domain.domain_id);
    domain.ranges.forEach((range) => {
      const dx = getX(range.start);
      const dw = Math.max(4, (range.end - range.start) * sc);
      const midX = dx + dw / 2;
      parts.push(
        `<rect x="${dx.toFixed(2)}" y="${barY - 12}" width="${dw.toFixed(2)}" height="28" fill="${color}" rx="4" opacity="0.92"/>`
      );
      if (dw >= 30) {
        parts.push(
          `<text x="${midX.toFixed(2)}" y="${barY + 6}" font-family="${FONT}" font-size="10" font-weight="600" fill="#1e293b" text-anchor="middle" opacity="0.85">${svgEsc(domain.domain_id)}</text>`
        );
      }
      if (dw >= 38) {
        parts.push(
          `<text x="${midX.toFixed(2)}" y="${barY + 28}" font-family="${FONT}" font-size="9.5" fill="#94a3b8" text-anchor="middle">${range.start}\u2013${range.end}</text>`
        );
      }
    });
  });

  // Binding site lollipops
  const sortedBS = [...bindingSites].sort((a, b) => a.location.start - b.location.start);
  let lastBsX = -Infinity;
  let bsAlt = false;
  sortedBS.forEach((f) => {
    const bx = getX(f.location.start);
    bsAlt = bx - lastBsX < 34 ? !bsAlt : false;
    lastBsX = bx;
    const stickTop = bsAlt ? barY - 36 : barY - 20;
    const circY = stickTop - 5;
    parts.push(
      `<line x1="${bx.toFixed(2)}" y1="${barY - 1}" x2="${bx.toFixed(2)}" y2="${stickTop}" stroke="#ef4444" stroke-width="1.5" stroke-linecap="round"/>`
    );
    parts.push(`<circle cx="${bx.toFixed(2)}" cy="${circY}" r="4" fill="#ef4444" opacity="0.9"/>`);
    parts.push(
      `<text x="${bx.toFixed(2)}" y="${circY - 7}" font-family="${FONT}" font-size="8" font-weight="600" fill="#dc2626" text-anchor="middle">${f.location.start}</text>`
    );
  });

  // Active site lollipops
  activeSites.forEach((f) => {
    const ax = getX(f.location.start);
    const desc = (f.description || '').trim();
    const stickTop = barY - 48;
    const dimCy = stickTop - 8;
    parts.push(
      `<line x1="${ax.toFixed(2)}" y1="${barY - 1}" x2="${ax.toFixed(2)}" y2="${stickTop}" stroke="#d97706" stroke-width="1.5" stroke-linecap="round"/>`
    );
    parts.push(
      `<polygon points="${ax.toFixed(2)},${dimCy - 7} ${(ax - 5.5).toFixed(2)},${dimCy} ${ax.toFixed(2)},${dimCy + 7} ${(ax + 5.5).toFixed(2)},${dimCy}" fill="#d97706" opacity="0.95"/>`
    );
    parts.push(
      `<text x="${ax.toFixed(2)}" y="${dimCy - 11}" font-family="${FONT}" font-size="8" font-weight="700" fill="#b45309" text-anchor="middle">${f.location.start}</text>`
    );
    if (desc) {
      parts.push(
        `<text x="${ax.toFixed(2)}" y="${dimCy - 21}" font-family="${FONT}" font-size="7.5" font-style="italic" fill="#92400e" text-anchor="middle">${svgEsc(desc)}</text>`
      );
    }
  });

  // Position ticks
  const posY = y + barPanelH - 11;
  parts.push(`<text x="${PAD}" y="${posY}" font-family="${FONT}" font-size="10" fill="#94a3b8">${minPos}</text>`);
  parts.push(`<text x="${W - PAD}" y="${posY}" font-family="${FONT}" font-size="10" fill="#94a3b8" text-anchor="end">${maxPos}</text>`);

  y += barPanelH + 14;

  // Wrapped legend row(s)
  let lx = PAD;
  let ly = y + 10;
  legendItems.forEach((it) => {
    if (lx > PAD && lx + it.width > W - PAD) {
      lx = PAD;
      ly += 22;
    }
    if (it.kind === 'domain') {
      parts.push(`<rect x="${lx}" y="${ly - 9}" width="12" height="12" fill="${it.color}" rx="3" opacity="0.9"/>`);
      parts.push(`<text x="${lx + 17}" y="${ly + 1}" font-family="${FONT}" font-size="11" fill="#475569">${svgEsc(it.id)}</text>`);
    } else if (it.kind === 'binding') {
      parts.push(`<line x1="${lx + 5}" y1="${ly - 7}" x2="${lx + 5}" y2="${ly + 2}" stroke="#ef4444" stroke-width="1.5" stroke-linecap="round"/>`);
      parts.push(`<circle cx="${lx + 5}" cy="${ly - 10}" r="3.8" fill="#ef4444" opacity="0.9"/>`);
      parts.push(`<text x="${lx + 17}" y="${ly + 1}" font-family="${FONT}" font-size="11" fill="#475569">${svgEsc(it.label)}</text>`);
    } else {
      parts.push(`<line x1="${lx + 5}" y1="${ly - 7}" x2="${lx + 5}" y2="${ly + 2}" stroke="#d97706" stroke-width="1.5" stroke-linecap="round"/>`);
      parts.push(`<polygon points="${lx + 5},${ly - 17} ${lx},${ly - 11} ${lx + 5},${ly - 5} ${lx + 10},${ly - 11}" fill="#d97706" opacity="0.95"/>`);
      parts.push(`<text x="${lx + 17}" y="${ly + 1}" font-family="${FONT}" font-size="11" fill="#475569">${svgEsc(it.label)}</text>`);
    }
    lx += it.width;
  });

  // Divider before 2-column body
  const dividerY = bodyY - 12;
  parts.push(`<line x1="${PAD - 12}" y1="${dividerY}" x2="${W - PAD + 12}" y2="${dividerY}" stroke="#e2e8f0" stroke-width="1.5"/>`);

  // ── LEFT COLUMN: DOMAIN INFORMATION ─────────────────────────
  parts.push(
    `<text x="${PAD}" y="${bodyY + 17}" font-family="${FONT}" font-size="14.5" font-weight="700" fill="#0f172a">Domain Information</text>`
  );
  const pillLabel = `${nDomains} domain${nDomains !== 1 ? 's' : ''}`;
  const pillW = pillLabel.length * 6.8 + 18;
  parts.push(
    `<rect x="${PAD + leftColW - pillW}" y="${bodyY + 3}" width="${pillW}" height="19" fill="#f1f5f9" rx="9.5" stroke="#e2e8f0" stroke-width="1"/>`
  );
  parts.push(
    `<text x="${PAD + leftColW - pillW / 2}" y="${bodyY + 16}" font-family="${FONT}" font-size="10.5" fill="#64748b" text-anchor="middle">${svgEsc(pillLabel)}</text>`
  );

  const contentTopY = bodyY + sectionTitleH;
  const lvlColors = [
    { fill: '#fee2e2', text: '#b91c1c' },
    { fill: '#dbeafe', text: '#1d4ed8' },
    { fill: '#dcfce7', text: '#15803d' },
    { fill: '#ede9fe', text: '#6d28d9' },
    { fill: '#ffedd5', text: '#b45309' },
  ];
  const domainAverages = plddtState?.domainAverages || {};

  if (nDomains === 0) {
    parts.push(
      `<rect x="${PAD}" y="${contentTopY}" width="${leftColW}" height="140" fill="#ffffff" rx="10" stroke="#cbd5e1" stroke-width="1.2" stroke-dasharray="5 4"/>`
    );
    parts.push(
      `<text x="${PAD + leftColW / 2}" y="${contentTopY + 74}" font-family="${FONT}" font-size="12" fill="#64748b" text-anchor="middle">No domain annotations available</text>`
    );
  } else {
    sortedDomains.forEach((domain, i) => {
      const col = i % domCols;
      const row = Math.floor(i / domCols);
      const cx = PAD + col * (cardW + CARD_GAP);
      const cy = contentTopY + row * (CARD_H + CARD_GAP);
      const domColor = getSvgDomainColor(domain.domain_id);

      const bsCount = domain.ranges.reduce(
        (count, range) =>
          count +
          features.filter(
            (f) => f.location.start >= range.start && f.location.end <= range.end
          ).length,
        0
      );

      const parsedLvls = getDomainHierarchyLevels(domain);
      const lvls = parsedLvls.map((lv, idx) => ({
        badge: lv.badge,
        fill: lvlColors[idx].fill,
        text: lvlColors[idx].text,
        label: lv.label || 'N/A',
      }));

      // Card container
      parts.push(`<rect x="${cx + 2}" y="${cy + 3}" width="${cardW}" height="${CARD_H}" fill="#ddd6fe" rx="10" opacity="0.32"/>`);
      parts.push(`<rect x="${cx}" y="${cy}" width="${cardW}" height="${CARD_H}" fill="#faf5ff" rx="10" stroke="#c4b5fd" stroke-width="1.4"/>`);
      parts.push(`<rect x="${cx}" y="${cy + 10}" width="4" height="${CARD_H - 20}" fill="${domColor}" rx="2" opacity="0.9"/>`);

      // Domain ID + residue range summary
      const rangeStr = domain.ranges.map((r) => `${r.start}\u2013${r.end}`).join(', ');
      const maxRangeChars = Math.floor((cardW - 36) / 6.3);
      const clippedRange = rangeStr.length > maxRangeChars ? `${rangeStr.slice(0, maxRangeChars - 1)}\u2026` : rangeStr;
      parts.push(`<text x="${cx + 16}" y="${cy + 25}" font-family="${FONT}" font-size="14" font-weight="700" fill="#0f172a">${svgEsc(domain.domain_id)}</text>`);
      parts.push(`<text x="${cx + 16}" y="${cy + 41}" font-family="${MONO}" font-size="10.5" fill="#64748b">${svgEsc(clippedRange)}</text>`);
      parts.push(`<line x1="${cx + 12}" y1="${cy + 49}" x2="${cx + cardW - 12}" y2="${cy + 49}" stroke="#e9d8fd" stroke-width="1"/>`);

      // Badges row: binding sites, family ID, optional domain Avg pLDDT
      let bx = cx + 12;
      const by = cy + 56;
      const bsText = `${bsCount} ${bsCount === 1 ? 'site' : 'sites'}`;
      const bsW = Math.max(54, bsText.length * 6.5 + 16);
      parts.push(`<rect x="${bx}" y="${by}" width="${bsW}" height="19" fill="#ede9fe" rx="5"/>`);
      parts.push(`<text x="${bx + bsW / 2}" y="${by + 13}" font-family="${FONT}" font-size="10" font-weight="600" fill="#5b21b6" text-anchor="middle">${svgEsc(bsText)}</text>`);
      bx += bsW + 6;

      if (domain.family_id) {
        const fidW = Math.max(54, domain.family_id.length * 7 + 14);
        if (bx + fidW <= cx + cardW - 10) {
          parts.push(`<rect x="${bx}" y="${by}" width="${fidW}" height="19" fill="#fef9c3" rx="5"/>`);
          parts.push(`<text x="${bx + fidW / 2}" y="${by + 13}" font-family="${MONO}" font-size="10" fill="#854d0e" text-anchor="middle">${svgEsc(domain.family_id)}</text>`);
          bx += fidW + 6;
        }
      }

      const domPlddt = structureSource === 'afdb' ? domainAverages[domain.domain_id] : null;
      const band = getPlddtBand(domPlddt);
      if (band) {
        const pText = `pLDDT ${formatAveragePlddt(domPlddt)}`;
        const pW = Math.max(76, pText.length * 6.2 + 22);
        if (bx + pW <= cx + cardW - 10) {
          parts.push(`<rect x="${bx}" y="${by}" width="${pW}" height="19" fill="${band.color}" fill-opacity="0.18" stroke="${band.color}" stroke-opacity="0.65" stroke-width="1" rx="5"/>`);
          parts.push(`<rect x="${bx + 6}" y="${by + 6}" width="7" height="7" fill="${band.color}" rx="1.5"/>`);
          parts.push(`<text x="${bx + 17}" y="${by + 13}" font-family="${FONT}" font-size="10" font-weight="600" fill="#1e293b">${svgEsc(pText)}</text>`);
        }
      }

      // ECOD Hierarchy rows
      parts.push(`<text x="${cx + 12}" y="${cy + 92}" font-family="${FONT}" font-size="10.5" font-weight="700" fill="#334155">Hierarchy:</text>`);
      const maxLabelChars = Math.max(14, Math.floor((cardW - 56) / 6.3));
      lvls.forEach((lv, li) => {
        const rowY = cy + 111 + li * 21;
        parts.push(`<rect x="${cx + 12}" y="${rowY - 12}" width="18" height="16" fill="${lv.fill}" rx="4"/>`);
        parts.push(`<text x="${cx + 21}" y="${rowY}" font-family="${FONT}" font-size="9.5" font-weight="700" fill="${lv.text}" text-anchor="middle">${lv.badge}</text>`);
        const label = lv.label.length > maxLabelChars ? `${lv.label.slice(0, maxLabelChars - 1)}\u2026` : lv.label;
        parts.push(`<text x="${cx + 37}" y="${rowY}" font-family="${FONT}" font-size="10.5" fill="#374151">${svgEsc(label)}</text>`);
      });
    });
  }

  // ── RIGHT COLUMN: 3D STRUCTURE SNAPSHOT ─────────────────────
  parts.push(
    `<text x="${rightColX}" y="${bodyY + 17}" font-family="${FONT}" font-size="14.5" font-weight="700" fill="#0f172a">3D Structure</text>`
  );
  const modeLabel = showPlddtLegend ? 'pLDDT confidence' : 'Domains &amp; sites';
  const modePlain = showPlddtLegend ? 'pLDDT confidence' : 'Domains & sites';
  const modePillW = modePlain.length * 6.4 + 20;
  let rightPillEdge = rightColX + rightColW;
  parts.push(
    `<rect x="${rightPillEdge - modePillW}" y="${bodyY + 3}" width="${modePillW}" height="19" fill="#f1f5f9" rx="9.5" stroke="#e2e8f0" stroke-width="1"/>`
  );
  parts.push(
    `<text x="${rightPillEdge - modePillW / 2}" y="${bodyY + 16}" font-family="${FONT}" font-size="10.5" fill="#475569" text-anchor="middle">${modeLabel}</text>`
  );
  rightPillEdge -= modePillW + 8;

  if (showPlddtLegend && plddtState?.average !== null && plddtState?.average !== undefined) {
    const avgLabel = `Avg pLDDT: ${formatAveragePlddt(plddtState.average)}`;
    const avgW = avgLabel.length * 6.3 + 18;
    if (rightPillEdge - avgW > rightColX + 105) {
      parts.push(`<rect x="${rightPillEdge - avgW}" y="${bodyY + 3}" width="${avgW}" height="19" rx="9.5" fill="#eff6ff" stroke="#bfdbfe" stroke-width="1"/>`);
      parts.push(`<text x="${rightPillEdge - avgW / 2}" y="${bodyY + 16}" font-family="${FONT}" font-size="10.5" font-weight="600" fill="#1e40af" text-anchor="middle">${svgEsc(avgLabel)}</text>`);
    }
  }

  // Outer 3D card container
  parts.push(
    `<rect x="${rightColX}" y="${contentTopY}" width="${rightColW}" height="${bodyContentH}" fill="#ffffff" rx="10" stroke="#cbd5e1" stroke-width="1.5"/>`
  );

  const imgPad = 14;
  const imgX = rightColX + imgPad;
  const imgY = contentTopY + imgPad;
  const imgW = rightColW - imgPad * 2;
  const imgH = bodyContentH - imgPad * 2 - plddtFooterH;

  if (snapshot?.dataUrl) {
    const frameBg = snapshot.frameBg || '#ffffff';
    const showInnerFrame = !snapshot.transparent && frameBg.toLowerCase() !== '#ffffff';
    defs.push(
      `<clipPath id="structure-viewport-clip"><rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="7"/></clipPath>`
    );
    parts.push(
      `<rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="7" fill="${svgEsc(frameBg)}"/>`
    );
    parts.push(
      `<image x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" href="${svgEsc(snapshot.dataUrl)}" xlink:href="${svgEsc(snapshot.dataUrl)}" preserveAspectRatio="xMidYMid meet" clip-path="url(#structure-viewport-clip)"/>`
    );
    if (showInnerFrame) {
      parts.push(
        `<rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="7" fill="none" stroke="#e2e8f0" stroke-width="1"/>`
      );
    }
  } else {
    parts.push(
      `<rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="7" fill="#f8fafc" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="5 4"/>`
    );
    parts.push(
      `<text x="${imgX + imgW / 2}" y="${imgY + imgH / 2 - 4}" font-family="${FONT}" font-size="13" font-weight="600" fill="#64748b" text-anchor="middle">3D Structure Unavailable</text>`
    );
    parts.push(
      `<text x="${imgX + imgW / 2}" y="${imgY + imgH / 2 + 16}" font-family="${FONT}" font-size="11" fill="#94a3b8" text-anchor="middle">No rendered 3D model snapshot available at export time</text>`
    );
  }

  // Optional pLDDT confidence legend footer inside 3D card
  if (showPlddtLegend) {
    const footY = imgY + imgH + 8;
    parts.push(
      `<line x1="${imgX}" y1="${footY}" x2="${imgX + imgW}" y2="${footY}" stroke="#e2e8f0" stroke-width="1"/>`
    );
    const totalLegendW = PLDDT_COLORS.reduce((acc, { label }) => acc + label.length * 5.8 + 24, -10);
    let px = Math.max(imgX + 2, imgX + (imgW - totalLegendW) / 2);
    const py = footY + 19;
    PLDDT_COLORS.forEach(({ color, label }) => {
      const itemW = label.length * 5.8 + 24;
      parts.push(`<rect x="${px.toFixed(1)}" y="${py - 9}" width="10" height="10" rx="2" fill="${color}"/>`);
      parts.push(`<text x="${(px + 14).toFixed(1)}" y="${py}" font-family="${FONT}" font-size="10" fill="#475569">${svgEsc(label)}</text>`);
      px += itemW;
    });
  }

  const defsBlock = defs.length > 0 ? `<defs>${defs.join('')}</defs>` : '';

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${totalH}" viewBox="0 0 ${W} ${totalH}">` +
    defsBlock +
    `<rect width="${W}" height="${totalH}" fill="#f8fafc"/>` +
    parts.join('') +
    `</svg>`
  );
}
