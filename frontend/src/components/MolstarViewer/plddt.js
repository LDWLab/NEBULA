const COLORS = [
  { min: 90, color: '#0053d6', label: 'Very high (≥90)' },
  { min: 70, color: '#65cbf3', label: 'Confident (70–<90)' },
  { min: 50, color: '#ffdb13', label: 'Low (50–<70)' },
  { min: 0, color: '#ff7d45', label: 'Very low (<50)' },
];

export const PLDDT_COLORS = COLORS;

export function confidenceSelections(data, chainId = 'A') {
  const { residueNumber, confidenceScore } = data || {};
  if (!Array.isArray(residueNumber) || !Array.isArray(confidenceScore) ||
      residueNumber.length === 0 || residueNumber.length !== confidenceScore.length) {
    throw new Error('Invalid pLDDT confidence data');
  }

  const selections = [];
  residueNumber.forEach((residue, index) => {
    const score = confidenceScore[index];
    if (!Number.isInteger(residue) || residue < 1 ||
        (index > 0 && residue <= residueNumber[index - 1]) ||
        typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error('Invalid pLDDT confidence data');
    }
    const color = COLORS.find(band => score >= band.min).color;
    const previous = selections[selections.length - 1];
    if (previous && previous.color === color && previous.end_residue_number === residue - 1) {
      previous.end_residue_number = residue;
    } else {
      selections.push({
        struct_asym_id: chainId,
        start_residue_number: residue,
        end_residue_number: residue,
        color,
      });
    }
  });
  return selections;
}

export function computeAveragePlddt(data) {
  const scores = Array.isArray(data) ? data : data?.confidenceScore;
  if (!Array.isArray(scores)) {
    return null;
  }

  let sum = 0;
  let count = 0;
  for (const score of scores) {
    if (typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100) {
      sum += score;
      count += 1;
    }
  }

  return count > 0 ? sum / count : null;
}

export function formatAveragePlddt(avg) {
  if (typeof avg !== 'number' || !Number.isFinite(avg)) {
    return 'N/A';
  }
  return avg.toFixed(1);
}

export function getPlddtBand(score) {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    return null;
  }
  return COLORS.find(band => score >= band.min) || null;
}

function buildResidueScoreMap(data) {
  const scoreByResidue = new Map();
  if (!data) return scoreByResidue;

  const isValidScore = (s) => typeof s === 'number' && Number.isFinite(s) && s >= 0 && s <= 100;

  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i += 1) {
      const score = data[i];
      if (isValidScore(score)) {
        scoreByResidue.set(i + 1, score);
      }
    }
    return scoreByResidue;
  }

  const scores = data.confidenceScore;
  if (!Array.isArray(scores)) {
    return scoreByResidue;
  }

  const residues = data.residueNumber;
  if (Array.isArray(residues)) {
    const len = Math.min(residues.length, scores.length);
    for (let i = 0; i < len; i += 1) {
      const res = residues[i];
      const score = scores[i];
      if (Number.isInteger(res) && res >= 1 && isValidScore(score) && !scoreByResidue.has(res)) {
        scoreByResidue.set(res, score);
      }
    }
  } else {
    for (let i = 0; i < scores.length; i += 1) {
      const score = scores[i];
      if (isValidScore(score)) {
        scoreByResidue.set(i + 1, score);
      }
    }
  }

  return scoreByResidue;
}

function computeDomainAverageFromMap(scoreByResidue, ranges) {
  if (!scoreByResidue || scoreByResidue.size === 0 || !Array.isArray(ranges) || ranges.length === 0) {
    return null;
  }

  const validRanges = ranges.filter(
    (r) =>
      r &&
      typeof r.start === 'number' &&
      typeof r.end === 'number' &&
      Number.isFinite(r.start) &&
      Number.isFinite(r.end) &&
      r.start <= r.end,
  );
  if (validRanges.length === 0) {
    return null;
  }

  let sum = 0;
  let count = 0;
  for (const [res, score] of scoreByResidue.entries()) {
    if (validRanges.some((r) => res >= r.start && res <= r.end)) {
      sum += score;
      count += 1;
    }
  }

  return count > 0 ? sum / count : null;
}

export function computeDomainAveragePlddt(confidenceData, ranges) {
  const scoreByResidue = buildResidueScoreMap(confidenceData);
  return computeDomainAverageFromMap(scoreByResidue, ranges);
}

export function computeAllDomainPlddt(confidenceData, domains) {
  const averages = {};
  if (!Array.isArray(domains) || domains.length === 0) {
    return averages;
  }

  const scoreByResidue = buildResidueScoreMap(confidenceData);
  domains.forEach((domain, index) => {
    if (!domain || typeof domain !== 'object') return;
    const key = domain.domain_id ?? domain.id ?? String(index);
    const ranges = Array.isArray(domain.ranges)
      ? domain.ranges
      : (typeof domain.start === 'number' && typeof domain.end === 'number'
        ? [{ start: domain.start, end: domain.end }]
        : []);
    averages[key] = computeDomainAverageFromMap(scoreByResidue, ranges);
  });

  return averages;
}
