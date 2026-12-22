// One shared rule for what counts as an RPM (remote patient monitoring) alert.
// The dashboard KPI tile and the alert panel both use it, so the number on the
// tile always equals the number of alerts listed under it.

export const isAbnormalBp = (reading: any): boolean =>
  Number(reading?.systolic) > 140 ||
  Number(reading?.systolic) < 90 ||
  Number(reading?.diastolic) < 60;

// An alert stays "active" until the doctor or staff acknowledges it
// (acknowledging writes status: 'acknowledged' on the vitals record).
export const isActiveRpmAlert = (reading: any): boolean =>
  isAbnormalBp(reading) && !reading?.status;
