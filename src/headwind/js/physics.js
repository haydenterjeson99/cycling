// Cycling power model and its calibration against Strava history.
//
// The model is the standard steady-state balance: the power a rider puts into
// the pedals goes into rolling resistance, climbing against gravity, and
// pushing air out of the way.
//
//   P * eta = v * ( m*g*(sin(th) + Crr*cos(th)) + 0.5*rho*CdA*(v+w)*|v+w| )
//
// where v is ground speed, w is the headwind component of the wind (negative
// for a tailwind) and th = atan(grade). We solve it for v, which is what we
// actually want: given the rider's sustainable power and the road in front of
// them, how fast are they going?

const G = 9.80665;

export const DEFAULTS = {
  riderMass: 82,      // kg, without bike
  bikeMass: 9.5,      // kg, bike + bottles + kit
  cda: 0.32,          // m^2, hoods on a road bike
  crr: 0.005,         // decent tyres on tarmac
  drivetrain: 0.97,   // 3% loss
  power: 190,         // W, sustainable for a long ride
  maxDescent: 16,     // m/s (~36 mph) sustained; corners, not power, cap a descent
  minSpeed: 1.4,      // m/s, walking pace floor on a wall
  fatigue: 0.06,      // fractional power loss per 4 h beyond the first
};

// Air density from the barometric formula, adjusted for temperature. Density
// varies about 12% between a cold morning at sea level and a hot afternoon at
// 1,500 m, which is worth more than it sounds when you're pushing 20 mph.
export function airDensity(elevationM = 0, tempC = 15) {
  const p0 = 101325;
  const T = tempC + 273.15;
  const p = p0 * Math.exp(-G * 0.0289644 * elevationM / (8.31447 * 288.15));
  return p / (287.058 * T);
}

// Net power required to hold ground speed v.
function powerFor(v, { grade, mass, cda, crr, rho, headwind, drivetrain }) {
  const th = Math.atan(grade);
  const rolling = mass * G * crr * Math.cos(th);
  const gravity = mass * G * Math.sin(th);
  const air = v + headwind;
  const drag = 0.5 * rho * cda * air * Math.abs(air);
  return (v * (rolling + gravity + drag)) / drivetrain;
}

// Ground speed for a given power. Monotonic in v over the range we care
// about, so plain bisection is both correct and fast enough to run for every
// one of several thousand track points.
export function speedFromPower(power, opts) {
  const {
    grade = 0, mass = 91.5, cda = DEFAULTS.cda, crr = DEFAULTS.crr,
    rho = 1.225, headwind = 0, drivetrain = DEFAULTS.drivetrain,
    maxDescent = DEFAULTS.maxDescent, minSpeed = DEFAULTS.minSpeed,
  } = opts;
  const p = { grade, mass, cda, crr, rho, headwind, drivetrain };

  let lo = 0.1;
  let hi = 40;
  // On a descent the rider may exceed the power-balance speed while coasting,
  // so the bracket has to start below whatever gravity alone would give.
  if (powerFor(lo, p) > power) {
    // Even crawling needs more than the rider has: they're walking or
    // grinding at the floor.
    return minSpeed;
  }
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (powerFor(mid, p) < power) lo = mid; else hi = mid;
  }
  const v = (lo + hi) / 2;
  return Math.max(minSpeed, Math.min(v, maxDescent));
}

export function riderParams(settings = {}) {
  const s = { ...DEFAULTS, ...settings };
  return {
    mass: s.riderMass + s.bikeMass,
    cda: s.cda,
    crr: s.crr,
    drivetrain: s.drivetrain,
    maxDescent: s.maxDescent,
    minSpeed: s.minSpeed,
    power: s.power,
    fatigue: s.fatigue,
  };
}

// Power available `hours` into the ride. Long days are slower days, and on an
// 8-hour ride ignoring this puts the back half of the route in the wrong hour.
export function powerAtHour(basePower, hours, fatigue = DEFAULTS.fatigue) {
  if (hours <= 1) return basePower;
  const decay = 1 - fatigue * ((hours - 1) / 4);
  return basePower * Math.max(0.65, decay);
}

// ---------------------------------------------------------------------------
// Calibration from Strava history
// ---------------------------------------------------------------------------

// Invert the model on a whole ride: what steady power would have produced this
// distance in this moving time over this much climbing?
//
// We approximate the route as half its distance climbing at grade 2*gain/dist
// and half descending at the same grade. That is crude on rolling terrain --
// real punchy roads have far steeper pitches than the average implies, so this
// under-reads power there -- which is exactly why `calibrate` weights the
// sample toward rides that resemble the route being planned.
export function impliedPower(activity, params) {
  const { distance, movingTime, elevationGain } = activity;
  if (!(distance > 1000) || !(movingTime > 300)) return null;
  const grade = Math.min(0.12, (2 * elevationGain) / distance);
  const rho = 1.2;

  const timeFor = (power) => {
    const up = speedFromPower(power, { ...params, grade, rho });
    const down = speedFromPower(power, { ...params, grade: -grade, rho });
    return distance / 2 / up + distance / 2 / down;
  };

  let lo = 40, hi = 600;
  if (timeFor(hi) > movingTime) return hi;
  if (timeFor(lo) < movingTime) return lo;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (timeFor(mid) > movingTime) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// Fit sustainable power from recent rides, weighted toward those that resemble
// the planned route in both length and hilliness. Similar rides are the honest
// comparison: a 20-minute flat sprint and a 130-mile day are different efforts,
// and averaging them gives a number that describes neither.
export function calibrate(activities, target, settings = {}) {
  const params = riderParams(settings);
  const rides = activities.filter(
    (a) => /ride/i.test(a.type) && a.distance > 8000 && a.movingTime > 900,
  );
  if (!rides.length) {
    return { power: params.power, source: 'default', sampleSize: 0, stopRatio: 1.25 };
  }

  const tKm = target.distance / 1000;
  const tClimb = (target.elevationGain || 0) / Math.max(1, tKm); // m per km

  const scored = [];
  for (const a of rides) {
    const p = impliedPower(a, params);
    if (p == null) continue;
    const km = a.distance / 1000;
    const climb = a.elevationGain / Math.max(1, km);
    // Log-distance and climbing-rate similarity, each on its own scale.
    const dDist = Math.log(km / tKm) / Math.log(2.2);      // ~1 per doubling
    const dClimb = (climb - tClimb) / 12;                   // ~1 per 12 m/km
    const w = Math.exp(-0.5 * (dDist * dDist + dClimb * dClimb));
    scored.push({ activity: a, power: p, weight: w });
  }
  if (!scored.length) {
    return { power: params.power, source: 'default', sampleSize: 0, stopRatio: 1.25 };
  }

  scored.sort((a, b) => b.weight - a.weight);
  const used = scored.slice(0, 12);
  const wsum = used.reduce((s, x) => s + x.weight, 0);
  const power = used.reduce((s, x) => s + x.power * x.weight, 0) / (wsum || 1);

  // Stopped time. Elapsed/moving on comparable rides is the only honest way to
  // guess how long this rider actually spends off the bike, and on a long day
  // it is worth more to the forecast than any refinement to the power number.
  const longRides = rides.filter((a) => a.movingTime > 3600 && a.elapsedTime > 0);
  const ratios = longRides.map((a) => a.elapsedTime / a.movingTime).sort((x, y) => x - y);
  const stopRatio = ratios.length
    ? ratios[Math.floor(ratios.length / 2)]
    : 1.0;

  return {
    power,
    stopRatio: Math.max(1, Math.min(1.6, stopRatio)),
    sampleSize: used.length,
    source: 'strava',
    neighbours: used.slice(0, 5).map((x) => ({
      name: x.activity.name,
      km: x.activity.distance / 1000,
      climbPerKm: x.activity.elevationGain / Math.max(1, x.activity.distance / 1000),
      power: x.power,
      weight: x.weight,
    })),
  };
}
