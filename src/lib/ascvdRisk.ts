/**
 * 10-year ASCVD risk — 2013 ACC/AHA Pooled Cohort Equations (Goff DC Jr et al.,
 * Circulation 2014;129(25 Suppl 2):S49-S73, Appendix 7, Table A).
 *
 * risk = 1 - S10 ^ exp( sum(beta * x) - mean )
 * with ln(age), ln(total cholesterol), ln(HDL-C), ln(systolic BP) split by
 * treatment status, and the published age interaction terms.
 *
 * The equations are validated for adults 40-79 years old. Values outside the
 * published ranges are still computed but flagged, because the model is not
 * calibrated there.
 */

export type AscvdGender = 'male' | 'female';
export type AscvdRace = 'white' | 'black';

export interface AscvdInput {
  age: number;
  gender: AscvdGender;
  race: AscvdRace;
  totalCholesterol: number;
  hdlCholesterol: number;
  systolicBp: number;
  onHypertensionTreatment: boolean;
  isSmoker: boolean;
  isDiabetic: boolean;
}

export interface AscvdResult {
  score: number;
  category: string;
  color: string;
  statin: string;
  inRange: boolean;
  warnings: string[];
}

export const ASCVD_RANGES = {
  ageMin: 40,
  ageMax: 79,
  totalCholesterolMin: 130,
  totalCholesterolMax: 320,
  hdlMin: 20,
  hdlMax: 100,
  systolicMin: 90,
  systolicMax: 200
} as const;

interface Coefficients {
  lnAge: number;
  lnAgeSquared: number;
  lnTotalCholesterol: number;
  lnAgeLnTotalCholesterol: number;
  lnHdl: number;
  lnAgeLnHdl: number;
  lnSystolicTreated: number;
  lnAgeLnSystolicTreated: number;
  lnSystolicUntreated: number;
  lnAgeLnSystolicUntreated: number;
  smoker: number;
  lnAgeSmoker: number;
  diabetes: number;
  mean: number;
  baselineSurvival: number;
}

const COEFFICIENTS: Record<string, Coefficients> = {
  whiteMale: {
    lnAge: 12.344,
    lnAgeSquared: 0,
    lnTotalCholesterol: 11.853,
    lnAgeLnTotalCholesterol: -2.664,
    lnHdl: -7.99,
    lnAgeLnHdl: 1.769,
    lnSystolicTreated: 1.797,
    lnAgeLnSystolicTreated: 0,
    lnSystolicUntreated: 1.764,
    lnAgeLnSystolicUntreated: 0,
    smoker: 7.837,
    lnAgeSmoker: -1.795,
    diabetes: 0.658,
    mean: 61.18,
    baselineSurvival: 0.9144
  },
  blackMale: {
    lnAge: 2.469,
    lnAgeSquared: 0,
    lnTotalCholesterol: 0.302,
    lnAgeLnTotalCholesterol: 0,
    lnHdl: -0.307,
    lnAgeLnHdl: 0,
    lnSystolicTreated: 1.916,
    lnAgeLnSystolicTreated: 0,
    lnSystolicUntreated: 1.809,
    lnAgeLnSystolicUntreated: 0,
    smoker: 0.549,
    lnAgeSmoker: 0,
    diabetes: 0.645,
    mean: 19.54,
    baselineSurvival: 0.8954
  },
  whiteFemale: {
    lnAge: -29.799,
    lnAgeSquared: 4.884,
    lnTotalCholesterol: 13.54,
    lnAgeLnTotalCholesterol: -3.114,
    lnHdl: -13.578,
    lnAgeLnHdl: 3.149,
    lnSystolicTreated: 2.019,
    lnAgeLnSystolicTreated: 0,
    lnSystolicUntreated: 1.957,
    lnAgeLnSystolicUntreated: 0,
    smoker: 7.574,
    lnAgeSmoker: -1.665,
    diabetes: 0.661,
    mean: -29.18,
    baselineSurvival: 0.9665
  },
  blackFemale: {
    lnAge: 17.114,
    lnAgeSquared: 0,
    lnTotalCholesterol: 0.94,
    lnAgeLnTotalCholesterol: 0,
    lnHdl: -18.92,
    lnAgeLnHdl: 4.475,
    lnSystolicTreated: 29.291,
    lnAgeLnSystolicTreated: -6.432,
    lnSystolicUntreated: 27.82,
    lnAgeLnSystolicUntreated: -6.087,
    smoker: 0.691,
    lnAgeSmoker: 0,
    diabetes: 0.874,
    mean: 86.61,
    baselineSurvival: 0.9533
  }
};

function coefficientsFor(gender: AscvdGender, race: AscvdRace): Coefficients {
  if (gender === 'male') {
    return race === 'black' ? COEFFICIENTS.blackMale : COEFFICIENTS.whiteMale;
  }
  return race === 'black' ? COEFFICIENTS.blackFemale : COEFFICIENTS.whiteFemale;
}

function collectWarnings(input: AscvdInput): string[] {
  const warnings: string[] = [];
  if (input.age < ASCVD_RANGES.ageMin || input.age > ASCVD_RANGES.ageMax) {
    warnings.push(
      `المعادلة معتمدة للأعمار من ${ASCVD_RANGES.ageMin} إلى ${ASCVD_RANGES.ageMax} سنة فقط، والعمر المدخل خارج هذا النطاق.`
    );
  }
  if (input.totalCholesterol < ASCVD_RANGES.totalCholesterolMin || input.totalCholesterol > ASCVD_RANGES.totalCholesterolMax) {
    warnings.push(
      `الكوليسترول الكلي خارج نطاق المعادلة (${ASCVD_RANGES.totalCholesterolMin}-${ASCVD_RANGES.totalCholesterolMax} mg/dL).`
    );
  }
  if (input.hdlCholesterol < ASCVD_RANGES.hdlMin || input.hdlCholesterol > ASCVD_RANGES.hdlMax) {
    warnings.push(`الكوليسترول الحميد HDL خارج نطاق المعادلة (${ASCVD_RANGES.hdlMin}-${ASCVD_RANGES.hdlMax} mg/dL).`);
  }
  if (input.systolicBp < ASCVD_RANGES.systolicMin || input.systolicBp > ASCVD_RANGES.systolicMax) {
    warnings.push(`الضغط الانقباضي خارج نطاق المعادلة (${ASCVD_RANGES.systolicMin}-${ASCVD_RANGES.systolicMax} mmHg).`);
  }
  return warnings;
}

export function computeAscvdRisk(input: AscvdInput): AscvdResult {
  const warnings = collectWarnings(input);
  const c = coefficientsFor(input.gender, input.race);

  const lnAge = Math.log(Math.max(input.age, 1));
  const lnTotalCholesterol = Math.log(Math.max(input.totalCholesterol, 1));
  const lnHdl = Math.log(Math.max(input.hdlCholesterol, 1));
  const lnSystolic = Math.log(Math.max(input.systolicBp, 1));

  let sum = 0;
  sum += c.lnAge * lnAge;
  sum += c.lnAgeSquared * lnAge * lnAge;
  sum += c.lnTotalCholesterol * lnTotalCholesterol;
  sum += c.lnAgeLnTotalCholesterol * lnAge * lnTotalCholesterol;
  sum += c.lnHdl * lnHdl;
  sum += c.lnAgeLnHdl * lnAge * lnHdl;

  if (input.onHypertensionTreatment) {
    sum += c.lnSystolicTreated * lnSystolic;
    sum += c.lnAgeLnSystolicTreated * lnAge * lnSystolic;
  } else {
    sum += c.lnSystolicUntreated * lnSystolic;
    sum += c.lnAgeLnSystolicUntreated * lnAge * lnSystolic;
  }

  if (input.isSmoker) {
    sum += c.smoker;
    sum += c.lnAgeSmoker * lnAge;
  }
  if (input.isDiabetic) {
    sum += c.diabetes;
  }

  const exponent = Math.min(Math.exp(sum - c.mean), 700);
  const rawRisk = 1 - Math.pow(c.baselineSurvival, exponent);
  const score = Math.max(0, Math.min(100, Number((rawRisk * 100).toFixed(1))));

  if (score < 5) {
    return {
      score,
      category: 'خطر منخفض (Low Risk < 5%)',
      color: 'text-emerald-700 bg-emerald-50 border-emerald-200',
      statin: 'التأكيد على نمط الحياة الصحي والنشاط البدني دون الحاجة للستاتين، مع إعادة التقييم كل 4-6 سنوات.',
      inRange: warnings.length === 0,
      warnings
    };
  }
  if (score < 7.5) {
    return {
      score,
      category: 'خطر حدّي (Borderline 5% - 7.4%)',
      color: 'text-amber-700 bg-amber-50 border-amber-200',
      statin:
        'مناقشة عوامل تعزيز الخطر (Risk Enhancers) مع المريض. يُنصح بستاتين متوسط القوة إذا كان هناك تاريخ عائلي مبكر أو عوامل تعزيز خطر أخرى.',
      inRange: warnings.length === 0,
      warnings
    };
  }
  if (score < 20) {
    return {
      score,
      category: 'خطر متوسط (Intermediate 7.5% - 19.9%)',
      color: 'text-orange-700 bg-orange-50 border-orange-200',
      statin:
        'موصى به: ستاتين متوسط القوة (Moderate-intensity Statin مثل Atorvastatin 20mg أو Rosuvastatin 10mg) لخفض LDL بنسبة 30-49%.',
      inRange: warnings.length === 0,
      warnings
    };
  }
  return {
    score,
    category: 'خطر مرتفع (High Risk ≥ 20%)',
    color: 'text-red-700 bg-red-50 border-red-200',
    statin:
      'علاج حاسم: ستاتين عالي القوة (High-intensity Statin مثل Atorvastatin 40-80mg أو Rosuvastatin 20-40mg) لخفض LDL أكثر من 50%، مع تقييم إضافة Ezetimibe.',
    inRange: warnings.length === 0,
    warnings
  };
}
