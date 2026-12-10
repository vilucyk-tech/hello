'use strict';

/** Shared time and angle helpers. Meeus angles are degrees unless noted. */
class Astro {
  static rad(d) { return d * Math.PI / 180; }
  static deg(r) { return r * 180 / Math.PI; }
  static wrap(d) { return ((d % 360) + 360) % 360; }

  static julianDay(date) {
    return date.getTime() / 86400000 + 2440587.5;
  }

  static dateFromJd(jd) {
    return new Date((jd - 2440587.5) * 86400000);
  }

  /** TT → UTC. ΔT ≈ 69.184 s while TAI−UTC = 37 (no leap second since 2017). */
  static jdeToDate(jde) {
    return new Date((jde - 2440587.5) * 86400000 - 69184);
  }

  static offsetMinutes(date, timeZone) {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const p = {};
    for (const part of fmt.formatToParts(date)) {
      if (part.type !== 'literal') p[part.type] = part.value;
    }
    let hour = Number(p.hour);
    if (hour === 24) hour = 0;
    const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, hour, +p.minute, +p.second);
    return Math.round((asUTC - date.getTime()) / 60000);
  }

  static civil(date, timeZone) {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit'
    });
    const p = {};
    for (const part of fmt.formatToParts(date)) {
      if (part.type !== 'literal') p[part.type] = part.value;
    }
    return { y: +p.year, m: +p.month, d: +p.day };
  }

  /** UTC instant of a wall-clock time in an IANA zone. */
  static zoned(y, m, d, h, min, timeZone) {
    let utc = Date.UTC(y, m - 1, d, h, min, 0);
    for (let i = 0; i < 3; i++) {
      utc = Date.UTC(y, m - 1, d, h, min, 0) - Astro.offsetMinutes(new Date(utc), timeZone) * 60000;
    }
    return new Date(utc);
  }

  static gmst(jd) {
    const T = (jd - 2451545) / 36525;
    return Astro.wrap(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T - T * T * T / 38710000);
  }
}

/** Solar coordinates and rise/set. NOAA/Meeus low-precision series, iterated once. */
class SunCalc {
  static coords(jd) {
    const T = (jd - 2451545) / 36525;
    const L0 = Astro.wrap(280.46646 + T * (36000.76983 + 0.0003032 * T));
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const Mr = Astro.rad(M);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const C = (1.914602 - T * (0.004817 + 0.000014 * T)) * Math.sin(Mr)
      + (0.019993 - 0.000101 * T) * Math.sin(2 * Mr)
      + 0.000289 * Math.sin(3 * Mr);
    const omega = 125.04 - 1934.136 * T;
    const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(Astro.rad(omega));
    const sec = 21.448 - T * (46.815 + T * (0.00059 - T * 0.001813));
    const eps = 23 + (26 + sec / 60) / 60 + 0.00256 * Math.cos(Astro.rad(omega));
    const epsR = Astro.rad(eps);
    const y = Math.tan(epsR / 2) ** 2;
    const l0 = Astro.rad(L0);
    const eq = y * Math.sin(2 * l0) - 2 * e * Math.sin(Mr)
      + 4 * e * y * Math.sin(Mr) * Math.cos(2 * l0)
      - 0.5 * y * y * Math.sin(4 * l0) - 1.25 * e * e * Math.sin(2 * Mr);
    const dec = Astro.deg(Math.asin(Math.sin(epsR) * Math.sin(Astro.rad(lambda))));
    const v = M + C;
    const R = (1.000001018 * (1 - e * e)) / (1 + e * Math.cos(Astro.rad(v)));
    return { dec, eqTime: Astro.deg(eq) * 4, lambda: Astro.wrap(lambda), eps, R };
  }

  static position(date, lat, lon) {
    const c = SunCalc.coords(Astro.julianDay(date));
    const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes()
      + date.getUTCSeconds() / 60 + date.getUTCMilliseconds() / 60000;
    let ha = (utcMin + c.eqTime) / 4 + lon - 180;
    ha = ((ha + 180) % 360 + 360) % 360 - 180;
    const latR = Astro.rad(lat);
    const decR = Astro.rad(c.dec);
    const haR = Astro.rad(ha);
    const sinAlt = Math.sin(latR) * Math.sin(decR) + Math.cos(latR) * Math.cos(decR) * Math.cos(haR);
    const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
    let az = 0;
    const cosAlt = Math.cos(alt);
    if (Math.abs(cosAlt) > 1e-6) {
      const cosAz = (Math.sin(decR) - Math.sin(latR) * Math.sin(alt)) / (Math.cos(latR) * cosAlt);
      az = Astro.deg(Math.acos(Math.max(-1, Math.min(1, cosAz))));
      if (ha > 0) az = 360 - az;
    }
    return { altitude: Astro.deg(alt), azimuth: az, dec: c.dec };
  }

  static _event(jd0, lat, lon, h0, mode) {
    const solve = (guessMin) => {
      const c = SunCalc.coords(jd0 + guessMin / 1440);
      if (mode === 'noon') return 720 - 4 * lon - c.eqTime;
      const cosH = (Math.sin(Astro.rad(h0)) - Math.sin(Astro.rad(lat)) * Math.sin(Astro.rad(c.dec)))
        / (Math.cos(Astro.rad(lat)) * Math.cos(Astro.rad(c.dec)));
      if (cosH > 1) return { polar: 'below' };
      if (cosH < -1) return { polar: 'above' };
      const ha = Astro.deg(Math.acos(cosH));
      return mode === 'rise' ? 720 - 4 * (lon + ha) - c.eqTime : 720 - 4 * (lon - ha) - c.eqTime;
    };
    let m = solve(720);
    if (m && m.polar) return m;
    m = solve(m);
    if (m && m.polar) return m;
    m = solve(m);
    if (m && m.polar) return m;
    return { date: Astro.dateFromJd(jd0 + m / 1440) };
  }

  /** Events for the civil date of `date` in `timeZone`. h0: −0.833° rise, −6° civil. */
  static day(date, lat, lon, timeZone) {
    const { y, m, d } = Astro.civil(date, timeZone);
    const jd0 = Astro.julianDay(new Date(Date.UTC(y, m - 1, d)));
    const rise = SunCalc._event(jd0, lat, lon, -0.833, 'rise');
    const set = SunCalc._event(jd0, lat, lon, -0.833, 'set');
    const noon = SunCalc._event(jd0, lat, lon, 0, 'noon');
    const dawn = SunCalc._event(jd0, lat, lon, -6, 'rise');
    const dusk = SunCalc._event(jd0, lat, lon, -6, 'set');
    let polar = null;
    if (rise.polar === 'above') polar = 'day';
    else if (rise.polar === 'below') polar = 'night';
    let civil = null;
    if (dawn.polar === 'above') civil = 'always';
    else if (dawn.polar === 'below') civil = 'never';
    let lengthMin = null;
    if (polar === 'day') lengthMin = 1440;
    else if (polar === 'night') lengthMin = 0;
    else if (rise.date && set.date) lengthMin = Math.round((set.date - rise.date) / 60000);
    return {
      rise: rise.date || null,
      set: set.date || null,
      noon: noon.date,
      dawn: dawn.date || null,
      dusk: dusk.date || null,
      polar,
      civil,
      lengthMin
    };
  }
}

/**
 * Moon: Meeus ch.47 truncated series (tables 47.A/B), ch.48 phase angle
 * and illuminated fraction, ch.49 true new/full times.
 */
class MoonCalc {
  static LON = [
    [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968], [0, 0, 2, 0, 213618, -569925],
    [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149], [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138],
    [2, 0, 1, 0, 53322, -170733], [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
    [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0], [0, 0, 1, -2, 10980, 79661],
    [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210], [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208],
    [2, 1, 0, 0, -6766, 30824], [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
    [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403], [0, 1, -2, 0, -2689, -7003],
    [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056], [1, 0, 1, 0, -2348, 6322], [2, -2, 0, 0, 2236, -9884],
    [0, 1, 2, 0, -2120, 5751], [0, 2, 0, 0, -2069, 0], [2, -2, -1, 0, 2048, -4950], [2, 0, 1, -2, -1773, 4130],
    [2, 0, 0, 2, -1595, 0], [4, -1, -1, 0, 1215, -3958], [0, 0, 2, 2, -1110, 0], [3, 0, -1, 0, -892, 3258],
    [2, 1, 1, 0, -810, 2616], [4, -1, -2, 0, 759, -1897], [0, 2, -1, 0, -713, -2117], [2, 2, -1, 0, -700, 2354],
    [2, 1, -2, 0, 691, 0], [2, -1, 0, -2, 596, 0], [4, 0, 1, 0, 549, -1423], [0, 0, 4, 0, 537, -1117],
    [4, -1, 0, 0, 520, -1571], [1, 0, -2, 0, -487, -1739], [2, 1, 0, -2, -399, 0], [0, 0, 2, -2, -381, -4421],
    [1, 1, 1, 0, 351, 0], [3, 0, -2, 0, -340, 0], [4, 0, -3, 0, 330, 0], [2, -1, 2, 0, 327, 0],
    [0, 2, 1, 0, -323, 1165], [1, 1, -1, 0, 299, 0], [2, 0, 3, 0, 294, 0], [2, 0, -1, -2, 0, 8752]
  ];

  static LAT = [
    [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
    [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198],
    [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324],
    [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463], [2, -1, 0, 1, 2211],
    [2, -1, -1, -1, 2065], [0, 1, -1, -1, -1870], [4, 0, -1, -1, 1828], [0, 1, 0, 1, -1794],
    [0, 0, 0, 3, -1749], [0, 1, -1, 1, -1565], [1, 0, 0, 1, -1491], [0, 1, 1, 1, -1475],
    [0, 1, 1, -1, -1410], [0, 1, 0, -1, -1344], [1, 0, 0, -1, -1335], [0, 0, 3, 1, 1107],
    [4, 0, 0, -1, 1021], [4, 0, -1, 1, 833], [0, 0, 1, -3, 777], [4, 0, -2, 1, 671],
    [2, 0, 0, -3, 607], [2, 0, 2, -1, 596], [2, -1, 1, -1, 491], [2, 0, -2, 1, -451],
    [0, 0, 3, -1, 439], [2, 0, 2, 1, 422], [2, 0, -3, -1, 421], [2, 1, -1, 1, -366],
    [2, 1, 0, 1, -351], [4, 0, 0, 1, 331], [2, -1, 1, 1, 315], [2, -2, 0, -1, 302],
    [0, 0, 1, 3, -283], [2, 1, 1, -1, -229], [1, 1, 0, -1, 223], [1, 1, 0, 1, 223],
    [0, 1, -2, -1, -220], [2, 1, -1, -1, -220], [1, 0, 1, 1, -185], [2, -1, -2, -1, 181],
    [0, 1, 2, 1, -177], [4, 0, -2, -1, 176], [4, -1, -1, -1, 166], [1, 0, 1, -1, -164],
    [4, 0, 1, -1, 132], [1, 0, -1, -1, -119], [4, -1, 0, -1, 115], [2, -2, 0, 1, 107]
  ];

  static position(jd) {
    const T = (jd - 2451545) / 36525;
    const T2 = T * T;
    const T3 = T2 * T;
    const T4 = T3 * T;
    const Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000;
    const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000;
    const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000;
    const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000;
    const F = 93.2720950 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000;
    const A1 = 119.75 + 131.849 * T;
    const A2 = 53.09 + 479264.29 * T;
    const A3 = 313.45 + 481266.484 * T;
    const E = 1 - 0.002516 * T - 0.0000074 * T2;
    const sin = (deg) => Math.sin(Astro.rad(deg));
    let sumL = 3958 * sin(A1) + 1962 * sin(Lp - F) + 318 * sin(A2);
    let sumR = 0;
    let sumB = -2235 * sin(Lp) + 382 * sin(A3) + 175 * sin(A1 - F) + 175 * sin(A1 + F)
      + 127 * sin(Lp - Mp) - 115 * sin(Lp + Mp);
    for (const row of MoonCalc.LON) {
      const arg = row[0] * D + row[1] * M + row[2] * Mp + row[3] * F;
      const am = Math.abs(row[1]);
      const ePow = am === 1 ? E : am === 2 ? E * E : 1;
      sumL += row[4] * sin(arg) * ePow;
      sumR += row[5] * Math.cos(Astro.rad(arg)) * ePow;
    }
    for (const row of MoonCalc.LAT) {
      const arg = row[0] * D + row[1] * M + row[2] * Mp + row[3] * F;
      const am = Math.abs(row[1]);
      const ePow = am === 1 ? E : am === 2 ? E * E : 1;
      sumB += row[4] * sin(arg) * ePow;
    }
    const lambda = Astro.wrap(Lp + sumL * 1e-6);
    const beta = sumB * 1e-6;
    const delta = 385000.56 + sumR * 1e-3;
    const eps = SunCalc.coords(jd).eps;
    const lam = Astro.rad(lambda);
    const bet = Astro.rad(beta);
    const ep = Astro.rad(eps);
    const ra = Math.atan2(Math.sin(lam) * Math.cos(ep) - Math.tan(bet) * Math.sin(ep), Math.cos(lam));
    const dec = Math.asin(Math.sin(bet) * Math.cos(ep) + Math.cos(bet) * Math.sin(ep) * Math.sin(lam));
    return { lambda, beta, delta, ra, dec };
  }

  static illumination(date) {
    const jd = Astro.julianDay(date);
    const moon = MoonCalc.position(jd);
    const sun = SunCalc.coords(jd);
    const dlon = Astro.rad(Astro.wrap(moon.lambda - sun.lambda));
    const psi = Math.acos(Math.max(-1, Math.min(1, Math.cos(Astro.rad(moon.beta)) * Math.cos(dlon))));
    const R = sun.R * 149597870.7;
    const phase = Math.atan2(R * Math.sin(psi), moon.delta - R * Math.cos(psi));
    return {
      k: (1 + Math.cos(phase)) / 2,
      elongation: Astro.wrap(moon.lambda - sun.lambda),
      delta: moon.delta
    };
  }

  static phaseJde(k, kind) {
    const T = k / 1236.85;
    const T2 = T * T;
    const T3 = T2 * T;
    const T4 = T3 * T;
    const JDE = 2451550.09766 + 29.530588861 * k + 0.00015437 * T2 - 0.00000015 * T3 + 0.00000000073 * T4;
    const E = 1 - 0.002516 * T - 0.0000074 * T2;
    const M = Astro.rad(2.5534 + 29.10535670 * k - 0.0000014 * T2 - 0.00000011 * T3);
    const Mp = Astro.rad(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4);
    const F = Astro.rad(160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4);
    const Om = Astro.rad(124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3);
    const c = kind === 'full'
      ? [-0.40614, 0.17302, 0.01614, 0.01043, 0.00734, -0.00515, 0.00209]
      : [-0.40720, 0.17241, 0.01608, 0.01039, 0.00739, -0.00514, 0.00208];
    let corr = c[0] * Math.sin(Mp)
      + c[1] * E * Math.sin(M)
      + c[2] * Math.sin(2 * Mp)
      + c[3] * Math.sin(2 * F)
      + c[4] * E * Math.sin(Mp - M)
      + c[5] * E * Math.sin(Mp + M)
      + c[6] * E * E * Math.sin(2 * M)
      - 0.00111 * Math.sin(Mp - 2 * F)
      - 0.00057 * Math.sin(Mp + 2 * F)
      + 0.00056 * E * Math.sin(2 * Mp + M)
      - 0.00042 * Math.sin(3 * Mp)
      + 0.00042 * E * Math.sin(M + 2 * F)
      + 0.00038 * E * Math.sin(M - 2 * F)
      - 0.00024 * E * Math.sin(2 * Mp - M)
      - 0.00017 * Math.sin(Om)
      - 0.00007 * Math.sin(Mp + 2 * M)
      + 0.00004 * Math.sin(2 * Mp - 2 * F)
      + 0.00004 * Math.sin(3 * M)
      + 0.00003 * Math.sin(Mp + M - 2 * F)
      + 0.00003 * Math.sin(2 * Mp + 2 * F)
      - 0.00003 * Math.sin(Mp + M + 2 * F)
      + 0.00003 * Math.sin(Mp - M + 2 * F)
      - 0.00002 * Math.sin(Mp - M - 2 * F)
      - 0.00002 * Math.sin(3 * Mp + M)
      + 0.00002 * Math.sin(4 * Mp);
    const extra = [
      [299.77, 0.107408, -0.009173], [251.88, 0.016321, 0], [251.83, 26.651886, 0], [349.42, 36.412478, 0],
      [84.66, 18.206239, 0], [141.74, 53.303771, 0], [207.14, 2.453732, 0], [154.84, 7.306860, 0],
      [34.52, 27.261239, 0], [207.19, 0.121824, 0], [291.34, 1.844379, 0], [161.72, 24.198154, 0],
      [239.56, 25.513099, 0], [331.55, 3.592518, 0]
    ];
    const ac = [0.000325, 0.000165, 0.000164, 0.000126, 0.000110, 0.000062, 0.000060, 0.000056, 0.000047, 0.000042, 0.000040, 0.000037, 0.000035, 0.000023];
    for (let i = 0; i < extra.length; i++) {
      corr += ac[i] * Math.sin(Astro.rad(extra[i][0] + extra[i][1] * k + extra[i][2] * T2));
    }
    return JDE + corr;
  }

  static phase(date, kind, which) {
    const syn = 29.530588861;
    const kNew = (Astro.julianDay(date) - 2451550.09766) / syn;
    let k = kind === 'full' ? Math.floor(kNew) + 0.5 : Math.floor(kNew);
    const target = date.getTime();
    const at = (kk) => Astro.jdeToDate(MoonCalc.phaseJde(kk, kind)).getTime();
    let t = at(k);
    for (let n = 0; n < 6; n++) {
      if (which === 'next' && t <= target) { k += 1; t = at(k); }
      else if (which === 'prev' && t > target) { k -= 1; t = at(k); }
      else break;
    }
    return new Date(t);
  }

  static _excess(ms, lat, lon) {
    const jd = Astro.julianDay(new Date(ms));
    const p = MoonCalc.position(jd);
    const H = Astro.rad(Astro.gmst(jd) + lon) - p.ra;
    const latR = Astro.rad(lat);
    const sinAlt = Math.sin(latR) * Math.sin(p.dec) + Math.cos(latR) * Math.cos(p.dec) * Math.cos(H);
    const alt = Astro.deg(Math.asin(Math.max(-1, Math.min(1, sinAlt))));
    const hp = Astro.deg(Math.asin(6378.14 / p.delta));
    return alt - (0.7275 * hp - 0.5666);
  }

  static appearance(elongation) {
    const el = Astro.wrap(elongation);
    const bands = [
      [10, '🌑', 'Молодик'],
      [80, '🌒', 'Молодий місяць'],
      [100, '🌓', 'Перша чверть'],
      [170, '🌔', 'Прибуваючий місяць'],
      [190, '🌕', 'Повня'],
      [260, '🌖', 'Спадаючий місяць'],
      [280, '🌗', 'Остання чверть'],
      [350, '🌘', 'Старий місяць'],
      [361, '🌑', 'Молодик']
    ];
    for (const band of bands) {
      if (el < band[0]) return { icon: band[1], name: band[2] };
    }
    return { icon: '🌑', name: 'Молодик' };
  }

  static riseSet(date, lat, lon, timeZone) {
    const { y, m, d } = Astro.civil(date, timeZone);
    const start = Astro.zoned(y, m, d, 0, 0, timeZone).getTime();
    const end = Astro.zoned(y, m, d + 1, 0, 0, timeZone).getTime();
    const steps = 24 * 6;
    const dt = (end - start) / steps;
    let prevT = start;
    let prev = MoonCalc._excess(prevT, lat, lon);
    let up = prev > 0;
    let down = prev <= 0;
    const events = [];
    for (let i = 1; i <= steps; i++) {
      const t = start + i * dt;
      const v = MoonCalc._excess(t, lat, lon);
      if (v > 0) down = false;
      if (v <= 0) up = false;
      if ((prev <= 0 && v > 0) || (prev > 0 && v <= 0)) {
        let a = prevT;
        let b = t;
        let fa = prev;
        for (let k = 0; k < 18; k++) {
          const mid = (a + b) / 2;
          const fm = MoonCalc._excess(mid, lat, lon);
          if ((fa <= 0 && fm <= 0) || (fa > 0 && fm > 0)) { a = mid; fa = fm; }
          else b = mid;
        }
        events.push({ kind: prev <= 0 ? 'rise' : 'set', date: new Date((a + b) / 2) });
      }
      prevT = t;
      prev = v;
    }
    return { events, alwaysUp: up, alwaysDown: down };
  }
}

/** Date-header interval intersection. Same-origin, cache-busted, no-store. */
class ClockSync {
  static offset = null;
  static uncertainty = null;
  static samples = 0;
  static minRtt = null;
  static lastRtt = null;
  static _lo = -Infinity;
  static _hi = Infinity;
  static _rejects = 0;
  static _resets = 0;
  static _timer = 0;
  static _busy = false;
  static _onFrame = null;

  static localNow() {
    return performance.timeOrigin + performance.now();
  }

  static corrected() {
    const local = ClockSync.localNow();
    return ClockSync.offset == null ? local : local + ClockSync.offset;
  }

  static start(onFrame) {
    ClockSync._onFrame = onFrame;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearTimeout(ClockSync._timer);
        ClockSync._timer = 0;
        return;
      }
      ClockSync._loop();
      ClockSync.measure();
    });
    ClockSync._loop();
    ClockSync.measure();
  }

  static _loop() {
    if (document.hidden) return;
    if (ClockSync._onFrame) ClockSync._onFrame(ClockSync.corrected());
    ClockSync._timer = setTimeout(() => ClockSync._loop(), 100);
  }

  static async measure() {
    if (ClockSync._busy) return;
    if (location.protocol === 'file:') {
      ClockSync.offset = null;
      ClockSync.samples = 0;
      if (ClockSync._onFrame) ClockSync._onFrame(ClockSync.corrected(), { done: true });
      return;
    }
    ClockSync._busy = true;
    ClockSync._lo = -Infinity;
    ClockSync._hi = Infinity;
    ClockSync._rejects = 0;
    ClockSync._resets = 0;
    ClockSync.samples = 0;
    ClockSync.minRtt = null;
    const target = 8;
    let tries = 0;
    let netFails = 0;
    try {
      while (ClockSync.samples < target && tries < 12) {
        tries++;
        if (ClockSync._onFrame) ClockSync._onFrame(ClockSync.corrected(), { measuring: true, tries, target });
        const result = await ClockSync._sample();
        if (result === 'network') {
          netFails++;
          if (netFails >= 2) break;
        } else netFails = 0;
        if (result === 'reset') {
          ClockSync._lo = -Infinity;
          ClockSync._hi = Infinity;
          ClockSync.samples = 0;
          ClockSync._rejects = 0;
        }
        await new Promise((r) => setTimeout(r, 90 + Math.random() * 220));
      }
    } catch (err) {
      ClockSync.offset = null;
    }
    if (ClockSync.samples < 4 || !Number.isFinite(ClockSync._lo) || ClockSync._lo > ClockSync._hi) {
      ClockSync.offset = null;
      ClockSync.uncertainty = null;
    } else {
      ClockSync.offset = (ClockSync._lo + ClockSync._hi) / 2;
      ClockSync.uncertainty = (ClockSync._hi - ClockSync._lo) / 2;
    }
    ClockSync._busy = false;
    if (ClockSync._onFrame) ClockSync._onFrame(ClockSync.corrected(), { done: true });
  }

  static async _sample() {
    const url = new URL(location.href);
    url.searchParams.set('_', Math.random().toString(36).slice(2));
    let res;
    let t0 = ClockSync.localNow();
    try {
      res = await fetch(url.href, {
        method: 'HEAD',
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' },
        signal: AbortSignal.timeout(5000)
      });
    } catch (err) {
      return 'network';
    }
    let t1 = ClockSync.localNow();
    let header = res.headers.get('Date');
    if (!header) {
      t0 = ClockSync.localNow();
      try {
        res = await fetch(url.href, {
          method: 'GET',
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' },
          signal: AbortSignal.timeout(5000)
        });
      } catch (err) {
        return 'network';
      }
      t1 = ClockSync.localNow();
      header = res.headers.get('Date');
      if (res.body) {
        try { await res.arrayBuffer(); } catch (err) { /* тіло відповіді не потрібне */ }
      }
    }
    if (!header) return 'nodate';
    // HF static Spaces answer with x-hub-cache: HIT and still a fresh Date.
// Only an explicit Age (cached for >0s) marks the header stale.
    const age = Number(res.headers.get('Age'));
    if (Number.isFinite(age) && age > 0) return 'stale';
    const s = Date.parse(header);
    if (!Number.isFinite(s)) return 'nodate';
    const year = new Date(s).getUTCFullYear();
    if (year < 2020 || year > 2100) return 'stale';
    const rtt = t1 - t0;
    if (rtt > 4000) return 'rtt';
    const lo = s - t1;
    const hi = s + 1000 - t0;
    if (!(lo <= hi)) return 'bad';
    if (ClockSync.samples === 0) {
      ClockSync._lo = lo;
      ClockSync._hi = hi;
      ClockSync.samples = 1;
    } else if (lo > ClockSync._hi || hi < ClockSync._lo) {
      ClockSync._rejects++;
      if (ClockSync._rejects >= 4 && ClockSync.samples < 3 && ClockSync._resets < 1) {
        ClockSync._resets++;
        return 'reset';
      }
      return 'outlier';
    } else {
      ClockSync._lo = Math.max(ClockSync._lo, lo);
      ClockSync._hi = Math.min(ClockSync._hi, hi);
      ClockSync.samples++;
      ClockSync._rejects = 0;
    }
    ClockSync.lastRtt = rtt;
    ClockSync.minRtt = ClockSync.minRtt == null ? rtt : Math.min(ClockSync.minRtt, rtt);
    return 'ok';
  }
}

class GeoIp {
  static async lookup() {
    try {
      const res = await fetch('https://ipwho.is/', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('status');
      const j = await res.json();
      if (!j || j.success === false || !j.ip) throw new Error('body');
      const tz = typeof j.timezone === 'string' ? j.timezone : (j.timezone && j.timezone.id) || null;
      const flag = j.flag && typeof j.flag === 'object' ? j.flag.emoji : (typeof j.flag === 'string' ? j.flag : '');
      const isp = j.connection && j.connection.isp;
      return {
        ip: String(j.ip),
        detail: [flag, j.city, j.country, isp].filter(Boolean).join(' · '),
        name: j.city || j.country || 'місце за IP',
        lat: typeof j.latitude === 'number' ? j.latitude : null,
        lon: typeof j.longitude === 'number' ? j.longitude : null,
        tz
      };
    } catch (err) {
      try {
        const res = await fetch('https://api.ipify.org?format=json', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error('status');
        const j = await res.json();
        if (!j || !j.ip) throw new Error('body');
        return { ip: String(j.ip), detail: '', name: null, lat: null, lon: null, tz: null, partial: true };
      } catch (err2) {
        return { error: true };
      }
    }
  }
}

const OKHTYRKA = Object.freeze({
  lat: 50.3116,
  lon: 34.8988,
  tz: 'Europe/Kyiv',
  name: 'Охтирка',
  tzHow: 'default'
});

class App {
  static place = OKHTYRKA;
  static nodes = null;
  static gpsLock = false;
  static _alt = '';
  static _moon = '';
  static _moonAt = 0;
  static _dayKey = '';
  static _fallback = false;

  static el(id) {
    const node = document.getElementById(id);
    if (!node) throw new Error('missing #' + id);
    return node;
  }

  static start() {
    App.nodes = {
      t: App.el('t'), d: App.el('d'), utc: App.el('utc'), date: App.el('kyivdate'),
      off: App.el('off'), acc: App.el('acc'), progress: App.el('progress'),
      ip: App.el('ip'), geo: App.el('geo'), sunplace: App.el('sunplace'),
      sun: App.el('sun'), sunlen: App.el('sunlen'), sunalt: App.el('sunalt'),
      tz: App.el('tzlabel'), gps: App.el('gps'), gpsmsg: App.el('gpsmsg'),
      moonico: App.el('moonico'), moonname: App.el('moonname'),
      moonbar: App.el('moonbar'), moonmeter: App.el('moonmeter'), moonmore: App.el('moonmore'),
      again: App.el('again'), clockCard: App.el('clock-card')
    };
    App.nodes.again.addEventListener('click', () => ClockSync.measure());
    App.nodes.gps.addEventListener('click', () => App.useGps());
    App.paintPlace();
    ClockSync.start((ms, info) => App.onFrame(ms, info));
    App.loadIp();
  }

  static onFrame(ms, info) {
    App.paintClocks(ms);
    if (info && info.measuring) {
      App.nodes.again.disabled = true;
      App.nodes.clockCard.setAttribute('aria-busy', 'true');
      App.setText(App.nodes.progress, 'вимір ' + info.tries + ' із ' + info.target);
      if (info.tries === 1) {
        App.nodes.off.classList.remove('is-ok', 'is-warn', 'is-bad');
        App.setText(App.nodes.off, 'Вимірюю відхилення годинника…');
        App.setText(App.nodes.acc, '');
      }
      return;
    }
    if (info && info.done) App.paintSync();
    App.paintSunAlt(ms);
    const dayKey = App.dayKey(new Date(ms), App.place.tz);
    if (dayKey !== App._dayKey) {
      App._dayKey = dayKey;
      App.paintSun(new Date(ms));
      App.paintMoon(new Date(ms));
      App._moonAt = ms;
    } else if (ms - App._moonAt > 60000) {
      App._moonAt = ms;
      App.paintMoon(new Date(ms));
    }
  }

  static paintSync() {
    const n = App.nodes;
    n.again.disabled = false;
    n.clockCard.removeAttribute('aria-busy');
    App.setText(n.progress, '');
    n.off.classList.remove('is-ok', 'is-warn', 'is-bad');
    if (ClockSync.offset == null) {
      n.off.classList.add('is-bad');
      App.setText(n.off, 'Не вдалося отримати час сервера. Показано час пристрою.');
      App.setText(n.acc, location.protocol === 'file:'
        ? 'Файл відкрито з диска: у відповіді немає заголовка Date.'
        : 'Сервер не повернув свіжий заголовок Date.');
      return;
    }
    const err = ClockSync.uncertainty;
    const off = ClockSync.offset;
    if (Math.abs(off) <= Math.max(err, 100)) {
      n.off.classList.add('is-ok');
      App.setText(n.off, 'Годинник збігається з сервером');
    } else if (off > 0) {
      n.off.classList.add('is-bad');
      App.setText(n.off, 'Твій годинник відстає на ' + App.num(off / 1000, 2) + ' с');
    } else {
      n.off.classList.add('is-warn');
      App.setText(n.off, 'Твій годинник поспішає на ' + App.num(Math.abs(off) / 1000, 2) + ' с');
    }
    const rtt = Math.round(ClockSync.lastRtt);
    const min = Math.round(ClockSync.minRtt);
    App.setText(n.acc, 'точність ±' + App.num(err / 1000, 2) + ' с · RTT ' + rtt + ' мс (мін. ' + min + ') · вимірів: ' + ClockSync.samples);
  }

  static paintClocks(ms) {
    const device = ClockSync.offset == null ? ms : ms - ClockSync.offset;
    const corrected = ms;
    App.setText(App.nodes.t, App.clock(corrected, 'Europe/Kyiv'));
    App.setText(App.nodes.d, App.clock(device, 'Europe/Kyiv'));
    App.setText(App.nodes.utc, 'UTC ' + App.clock(corrected, 'UTC'));
    const raw = new Intl.DateTimeFormat('uk-UA', {
      timeZone: 'Europe/Kyiv', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    }).format(new Date(corrected));
    App.setText(App.nodes.date, raw.charAt(0).toUpperCase() + raw.slice(1));
  }

  static async loadIp() {
    const info = await GeoIp.lookup();
    if (info.error) {
      App.setText(App.nodes.ip, 'Не вдалося визначити IP-адресу');
      App.setText(App.nodes.geo, 'Перевір з’єднання і онови сторінку.');
      if (!App.gpsLock) {
        App._fallback = true;
        App.paintPlace();
      }
      return;
    }
    App.setText(App.nodes.ip, info.ip);
    if (App.gpsLock) {
      if (info.detail) App.setText(App.nodes.geo, info.detail);
      return;
    }
    if (info.partial || info.lat == null || info.lon == null) {
      App.setText(App.nodes.geo, info.partial
        ? 'Місце за IP недоступне. Для Сонця показано Охтирку.'
        : 'Координати за IP недоступні. Для Сонця показано Охтирку.');
      App._fallback = true;
      App.paintPlace();
      return;
    }
    let tz = info.tz;
    let tzHow = 'ip';
    if (!tz || !App.zoneOk(tz)) {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Kyiv';
      tzHow = 'device';
    }
    App.place = { lat: info.lat, lon: info.lon, tz, name: info.name, tzHow };
    App._fallback = false;
    App.setText(App.nodes.geo, info.detail);
    App.paintPlace();
  }

  static useGps() {
    const msg = App.nodes.gpsmsg;
    if (!navigator.geolocation) {
      App.setText(msg, 'Браузер не підтримує геолокацію.');
      return;
    }
    App.setText(msg, 'Визначаю місце…');
    navigator.geolocation.getCurrentPosition((pos) => {
      App.gpsLock = true;
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      App.place = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        tz,
        name: 'GPS ' + App.coord(pos.coords.latitude, pos.coords.longitude),
        tzHow: 'device'
      };
      App._fallback = false;
      App.setText(msg, 'За GPS, точність ±' + Math.round(pos.coords.accuracy) + ' м.');
      App.paintPlace();
    }, (err) => {
      if (err && err.code === 1) App.setText(msg, 'Доступ до геолокації не надано.');
      else if (err && err.code === 3) App.setText(msg, 'Час очікування геолокації вичерпано.');
      else App.setText(msg, 'Не вдалося визначити місце за GPS.');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  static paintPlace() {
    const p = App.place;
    const where = p.tzHow === 'device' && p.name.indexOf('GPS') === 0
      ? p.name
      : p.name + ' · ' + App.coord(p.lat, p.lon);
    App.setText(App.nodes.sunplace, where);
    let tz = 'Пояс: ' + p.tz;
    if (p.tzHow === 'ip') tz += ' (за IP)';
    else if (p.tzHow === 'device') tz += ' (пояс пристрою)';
    else tz += ' (Охтирка)';
    App.setText(App.nodes.tz, tz);
    if (App._fallback) {
      App.setText(App.nodes.gpsmsg, 'Не вдалося визначити місце. Показано Охтирку.');
    }
    App._dayKey = App.dayKey(new Date(), p.tz);
    try {
      App.paintSun(new Date());
      App.paintMoon(new Date());
    } catch (err) {
      App.setText(App.nodes.sun, 'Не вдалося порахувати положення Сонця.');
    }
  }

  static paintSun(date) {
    const p = App.place;
    const day = SunCalc.day(date, p.lat, p.lon, p.tz);
    const hm = (d) => App.hm(d, p.tz);
    if (day.polar === 'day') App.setText(App.nodes.sun, 'Полярний день — Сонце не заходить');
    else if (day.polar === 'night') App.setText(App.nodes.sun, 'Полярна ніч — Сонце не сходить');
    else App.setText(App.nodes.sun, 'схід ' + hm(day.rise) + ' · полудень ' + hm(day.noon) + ' · захід ' + hm(day.set));
    const bits = [];
    if (day.dawn && day.dusk) {
      bits.push('світанок ' + hm(day.dawn));
      bits.push('присмерк ' + hm(day.dusk));
    }
    else if (day.civil === 'always') bits.push('Сонце не опускається до −6°');
    else if (day.civil === 'never') bits.push('Цивільні сутінки не настають');
    if (day.lengthMin != null) {
      const h = Math.floor(day.lengthMin / 60);
      const m = day.lengthMin % 60;
      bits.push(h > 0 ? 'світловий день ' + h + '\u00a0год ' + m + '\u00a0хв' : 'світловий день ' + m + '\u00a0хв');
    }
    App.setText(App.nodes.sunlen, bits.join('\n'));
    App._alt = '';
    App.paintSunAlt(date.getTime());
  }

  static paintSunAlt(ms) {
    const p = App.place;
    const pos = SunCalc.position(new Date(ms), p.lat, p.lon);
    const text = 'висота ' + App.num(pos.altitude, 1) + '° · азимут ' + Math.round(pos.azimuth) + '° (' + App.azName(pos.azimuth) + ')';
    if (text !== App._alt) {
      App._alt = text;
      App.nodes.sunalt.textContent = text;
    }
  }

  static paintMoon(date) {
    try {
      const ill = MoonCalc.illumination(date);
      const look = MoonCalc.appearance(ill.elongation);
      App.nodes.moonico.textContent = look.icon;
      App.setText(App.nodes.moonname, look.name);
      const pct = ill.k * 100;
      App.nodes.moonbar.style.width = pct.toFixed(1) + '%';
      App.nodes.moonmeter.setAttribute('aria-valuenow', pct.toFixed(1));
      const full = MoonCalc.phase(date, 'full', 'next');
      const neu = MoonCalc.phase(date, 'new', 'next');
      const age = (date.getTime() - MoonCalc.phase(date, 'new', 'prev').getTime()) / 86400000;
      const p = App.place;
      const hm = (d) => App.hm(d, p.tz);
      const kyiv = (d) => App.dateKyiv(d) + ', ' + App.hm(d, 'Europe/Kyiv');
      let rise = '';
      const rs = MoonCalc.riseSet(date, p.lat, p.lon, p.tz);
      if (rs.alwaysUp) rise = 'Місяць над обрієм цілу добу';
      else if (rs.alwaysDown) rise = 'Місяць під обрієм цілу добу';
      else {
        const up = rs.events.find((e) => e.kind === 'rise');
        const down = rs.events.find((e) => e.kind === 'set');
        const parts = [];
        if (up) parts.push('схід Місяця ' + hm(up.date));
        else parts.push('цієї доби Місяць не сходить');
        if (down) parts.push('захід Місяця ' + hm(down.date));
        else parts.push('цієї доби Місяць не заходить');
        rise = parts.join(' · ');
      }
      const text = 'Освітлено ' + App.num(pct, 1) + '% · вік ' + App.num(age, 1) + ' доби\n'
        + 'Повня: ' + kyiv(full) + ', Київ\n'
        + 'Молодик: ' + kyiv(neu) + ', Київ\n'
        + rise;
      if (text !== App._moon) {
        App._moon = text;
        App.nodes.moonmore.textContent = text;
      }
    } catch (err) {
      App.setText(App.nodes.moonmore, 'Не вдалося обчислити фазу Місяця.');
    }
  }

  static hm(date, timeZone) {
    const rounded = new Date(Math.round(date.getTime() / 60000) * 60000);
    return App.clock(rounded.getTime(), timeZone).slice(0, 5);
  }

  static clock(ms, timeZone) {
    const tenth = Math.floor(new Date(ms).getUTCMilliseconds() / 100);
    const floored = ms - (ms % 1000);
    const parts = new Intl.DateTimeFormat('uk-UA', {
      timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(floored));
    const g = (t) => {
      const v = parts.find((p) => p.type === t);
      return v ? v.value : '00';
    };
    let hour = g('hour');
    if (hour === '24') hour = '00';
    return hour + ':' + g('minute') + ':' + g('second') + '.' + tenth;
  }

  static dateKyiv(date) {
    return new Intl.DateTimeFormat('uk-UA', {
      timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', year: 'numeric'
    }).format(date).replace(/\s*р\.\s*$/, '');
  }

  static dayKey(date, timeZone) {
    const c = Astro.civil(date, timeZone);
    return c.y + '-' + c.m + '-' + c.d + '@' + timeZone + '@' + App.place.lat.toFixed(3);
  }

  static num(n, digits) {
    return n.toLocaleString('uk-UA', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  static coord(lat, lon) {
    const ns = lat >= 0 ? 'пн. ш.' : 'пд. ш.';
    const ew = lon >= 0 ? 'сх. д.' : 'зх. д.';
    return App.num(Math.abs(lat), 2) + '° ' + ns + ', ' + App.num(Math.abs(lon), 2) + '° ' + ew;
  }

  static azName(az) {
    const names = ['Пн', 'ПнСх', 'Сх', 'ПдСх', 'Пд', 'ПдЗх', 'Зх', 'ПнЗх'];
    return names[Math.round(Astro.wrap(az) / 45) % 8];
  }

  static zoneOk(tz) {
    try {
      Intl.DateTimeFormat('uk-UA', { timeZone: tz }).format(new Date());
      return true;
    } catch (err) {
      return false;
    }
  }

  static setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
}

if (typeof document !== 'undefined') App.start();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Astro, SunCalc, MoonCalc };
}
