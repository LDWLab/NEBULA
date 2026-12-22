import test from 'node:test';
import assert from 'node:assert/strict';
import { generateProteinSVG } from './exportProteinSvg.js';

const FAKE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const makeProtein = (domainCount) => ({
  primary_accession: 'P06169',
  organism_code: 'yeast',
  sequence_length: 563,
  domains: Array.from({ length: domainCount }, (_, idx) => ({
    domain_id: `nD${idx + 1}`,
    family_id: `e1pvdA${idx + 1}`,
    ranges: [{ start: 10 + idx * 65, end: 60 + idx * 65 }],
    hierarchy: {
      A: 'a/b three-layered sandwiches',
      X: 'TPP-binding domain',
      H: 'Thiamin diphosphate-binding fold',
      T: 'Pyruvate decarboxylase',
      F: 'PDC_N',
    },
  })),
  features: [
    { type: 'Binding site', description: 'Mg2+', location: { start: 444, end: 444 } },
    { type: 'Active site', description: 'Nucleophile', location: { start: 28, end: 28 } },
  ],
});

const parseDimensions = (svg) => {
  const m = svg.match(/width="(\d+)"\s+height="(\d+)"\s+viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(m, 'SVG must declare numeric width, height, and matching viewBox');
  assert.equal(m[1], m[3]);
  assert.equal(m[2], m[4]);
  return { width: Number(m[1]), height: Number(m[2]) };
};

test('produces near-square landscape SVG with W > H across domain counts 0..8', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 6, 8]) {
    const svg = generateProteinSVG(makeProtein(n), '4.1.1.1', {
      snapshot: { dataUrl: FAKE_PNG, width: 640, height: 480, frameBg: '#ffffff', transparent: true },
      structureSource: 'pdb',
      pdbEntry: { pdb_id: '1PVD', resolution: 2.3 },
    });
    const { width, height } = parseDimensions(svg);
    const ratio = width / height;
    assert.ok(width > height, `Expected W > H for ${n} domains, got ${width}x${height}`);
    assert.ok(
      ratio >= 1.05 && ratio <= 1.25,
      `Expected near-square aspect ratio (1.05..1.25) for ${n} domains, got ${ratio.toFixed(3)} (${width}x${height})`
    );
  }
});

test('embeds captured 3D structure image preserving aspect ratio and matching background', () => {
  const svg = generateProteinSVG(makeProtein(2), '4.1.1.1', {
    snapshot: { dataUrl: FAKE_PNG, width: 800, height: 600, frameBg: '#e9e6de', transparent: false },
    structureSource: 'pdb',
    pdbEntry: { pdb_id: '1PVD', resolution: 2.3 },
  });
  assert.ok(svg.includes('xmlns:xlink="http://www.w3.org/1999/xlink"'));
  assert.ok(svg.includes(`href="${FAKE_PNG}"`));
  assert.ok(svg.includes(`xlink:href="${FAKE_PNG}"`));
  assert.ok(svg.includes('preserveAspectRatio="xMidYMid meet"'));
  assert.ok(svg.includes('fill="#e9e6de"'));
  assert.ok(svg.includes('PDB 1PVD · 2.30 Å'));
});

test('renders clean placeholder when 3D snapshot is unavailable', () => {
  const svg = generateProteinSVG(makeProtein(1), '1.1.1.1', {
    snapshot: null,
    structureSource: 'afdb',
  });
  assert.ok(svg.includes('3D Structure Unavailable'));
  assert.ok(!svg.includes('<image '));
});

test('groups multi-segment domains onto a single card and renders AFDB pLDDT badges & legend', () => {
  const protein = {
    primary_accession: 'P00330',
    organism_code: 'yeast',
    sequence_length: 348,
    domains: [
      {
        domain_id: 'nD1',
        family_id: 'e4w6zA1',
        ranges: [
          { start: 1, end: 150 },
          { start: 295, end: 348 },
        ],
        hierarchy: { A: 'a+b', X: 'GroES-like', H: 'ADH', T: 'Catalytic', F: 'ADH_N' },
      },
    ],
    features: [],
  };
  const svg = generateProteinSVG(protein, '1.1.1.1', {
    snapshot: { dataUrl: FAKE_PNG, width: 640, height: 480, frameBg: '#ffffff', transparent: true },
    structureSource: 'afdb',
    colorMode: 'plddt',
    plddtState: { average: 93.4, domainAverages: { nD1: 95.1 } },
  });
  const { width, height } = parseDimensions(svg);
  assert.ok(width > height);
  // Disconnected segments appear together on one card (one Hierarchy: heading)
  assert.equal((svg.match(/Hierarchy:/g) || []).length, 1);
  assert.ok(svg.includes('1\u2013150, 295\u2013348'));
  assert.ok(svg.includes('pLDDT 95.1'));
  assert.ok(svg.includes('Avg pLDDT: 93.4'));
  assert.ok(svg.includes('Very high (≥90)'));
  assert.ok(svg.includes('Very low (&lt;50)'));
});
