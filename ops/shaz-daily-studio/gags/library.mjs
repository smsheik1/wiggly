// Ready-made drawings for the gags. Each takes a few settings and draws around its own 0,0.
// The world is black, white and gray; color belongs to Shaz, his things, the furniture he stands behind and the signs.
import { BROWN, GRAY, INK, flat, inside, limb, line, oval, place, shape, text } from "./ink.mjs";

const sign = (t, w, h, size, { bg = "#d3202b", fg = "#fff" } = {}) => `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="18" fill="${bg}" stroke="${INK}" stroke-width="10"/>${text(t, 0, size * 0.35, size, fg)}`;
const wood = (d) => `<path d="${d}" stroke="#a96d3d" stroke-width="8" stroke-linecap="round"/>`;

// ---------------- the cat: sits on y=0, looks at us, reaches to our left ----------------
const catEye = (x, open, lx, ly, r) => {
  const a = 48, b = 52, y = -4;
  if (open <= 0.05) return line(`${x - a},${y - 4} ${x},${y + 16} ${x + a},${y - 4}`, 13, 0.1, 0.1);
  const lid = y + b - 2 * b * open;
  const ball = `<ellipse cx="${x + lx}" cy="${y + ly}" rx="21" ry="29" fill="${INK}"/><circle cx="${x + lx - 7}" cy="${y + ly - 11}" r="7" fill="#fff"/><rect x="${x - 80}" y="${y - 90}" width="160" height="${lid - y + 90}" fill="${GRAY}"/>`;
  return oval(x, y, a, b) + inside(`${x},${y - b} ${x + a * 0.71},${y - b * 0.71} ${x + a},${y} ${x + a * 0.71},${y + b * 0.71} ${x},${y + b} ${x - a * 0.71},${y + b * 0.71} ${x - a},${y} ${x - a * 0.71},${y - b * 0.71}`, ball) + oval(x, y, a, b, "none")
    + (open < 0.98 ? line(`${x - a + 1},${lid + r} ${x},${lid - 3} ${x + a - 1},${lid - r}`, 13, 0.05, 0.05) : "");
};
const catHead = ({ eyes = 0.62, lx = 0, ly = 4, mouth = "flat" }) => {
  const face = "0,-128 86,-116 146,-50 164,24 128,92 60,122 0,126 -60,122 -128,92 -164,24 -146,-50 -86,-116";
  return shape("-128,-60! -142,-150 -120,-196! -70,-170 -26,-112!", GRAY) + shape("128,-60! 142,-150 120,-196! 70,-170 26,-112!")
    + flat("-112,-96! -118,-140 -110,-164! -84,-146 -62,-120!") + flat("112,-96! 118,-140 110,-164! 84,-146 62,-120!", GRAY)
    + shape(face) + inside(face, flat("-190,-150! -14,-150! -8,-90 -26,-30 -20,20 -64,62 -130,56 -190,60!", GRAY)) + shape(face, "none")
    + line("-24,-124 -20,-104 -22,-88") + line("4,-126 4,-100 2,-80") + line("32,-122 26,-104 26,-90")
    + catEye(-64, eyes, lx, ly, -5) + catEye(64, eyes, lx, ly, 5)
    + flat("-17,46! 0,40 17,46! 10,60 0,66 -10,60!") + line("0,64 0,72 0,78", 7, 0, 0)
    + { flat: line("-34,84 -14,88 0,76 14,88 34,84", 9, 0.15, 0.15), smirk: line("-34,80 -14,90 0,76 18,92 46,70", 9, 0.15, 0.15), talk: shape("-26,76! 0,84 26,76! 24,104 0,114 -24,104!", INK, 8) }[mouth]
    + ["-112,56 -160,50 -206,54", "-110,74 -156,80 -198,96", "112,56 160,50 206,54", "110,74 156,80 198,96"].map((w) => line(w, 6, 0, 0.6)).join("");
};
const paw = (x, y, r = 0) => place(oval(0, 0, 46, 36, "#fff", 12) + line("-22,6 -24,20 -20,32", 7) + line("4,8 4,24 8,34", 7), { x, y, r });
function cat({ paw: to = null, tail = 0, hx = 0, hy = 0, ...head }, at) {
  const body = "-74,-300! -120,-210 -118,-110 -92,-10! 130,-10! 178,-40 176,-130 140,-210 78,-300!";
  const t = [(to?.[0] - at.x) / at.s, (to?.[1] - at.y) / at.sy];
  return limb(`110,-34 190,-14 238,-50 ${244 + tail * 24},-120 ${218 + tail * 40},-180 ${214 + tail * 56},-226`, 66, GRAY)
    + shape(body) + inside(body, flat("96,-310! 200,-300! 220,-120! 170,-100 118,-150 110,-230!", GRAY)) + line("54,-14 40,-90 84,-136 130,-128", 9, 0.1, 0.4)
    + shape("-34,-262! 14,-262! 4,-228! -24,-228!", INK, 8) + shape("-24,-228! 4,-228! 24,-120! -8,-86! -38,-120!", INK, 8)
    + limb("30,-170 29,-110 24,-40") + paw(16, -32) + paw(104, -26)
    + (to ? limb(`-46,-196 ${(-46 + t[0]) / 2 + 20},${(-196 + t[1]) / 2 - 12} ${t[0] + 22},${t[1] - 4}`) + paw(t[0], t[1], -8) : limb("-58,-190 -72,-110 -66,-40") + paw(-78, -32))
    + place(catHead(head), { x: -26 + hx, y: -396 + hy });
}

// ---------------- the big shot: a made-up cartoon boss, never a real person ----------------
const bossHead = ({ mouth = "smug", angry = 0, crown = 1 }) => {
  const open = "-46,128! 0,122 46,128! 40,166 0,176 -40,166!";
  return oval(-150, 14, 34, 46, "#fff", 12) + oval(150, 14, 34, 46, "#fff", 12) + line("-160,2 -146,14 -156,30", 7) + line("160,2 146,14 156,30", 7)
    + shape("0,-160 100,-140 140,-60 146,40 134,120 80,176 0,188 -80,176 -134,120 -146,40 -140,-60 -100,-140")
    + shape("-146,-20! -160,-110 -110,-184 0,-196 110,-184 160,-110 146,-20! 128,-60 120,-92! 40,-116 -40,-116 -120,-92! -128,-60 -146,-20!", INK, 8)
    + line("-70,-158 -10,-172 50,-166", 7, 0.1, 0.1, "#fff") + line("-90,-132 0,-148 84,-138", 7, 0.1, 0.1, "#fff")
    + shape("-126,-46! -60,-52 -12,-46! -10,0 -34,30 -74,32 -112,18 -126,-46!", INK, 9) + shape("126,-46! 60,-52 12,-46! 10,0 34,30 74,32 112,18 126,-46!", INK, 9) + line("-14,-34 0,-40 14,-34", 12, 0, 0)
    + ["-98,-30 -76,8", "-78,-32 -62,-4", "40,-30 62,8", "60,-32 76,-4"].map((g) => line(g, 8, 0.1, 0.1, "#fff")).join("")
    + (angry ? line("-112,-74 -70,-70 -26,-54", 15, 0.1, 0.1) + line("112,-74 70,-70 26,-54", 15, 0.1, 0.1) : line("-112,-66 -70,-86 -28,-72", 15, 0.1, 0.1) + line("112,-82 70,-102 28,-84", 15, 0.1, 0.1))
    + flat("-26,34! -34,58 -20,72 0,76 20,72 34,58 26,34!", "#fff") + line("-26,36 -36,58 -20,72 0,68 20,72 36,58 26,36", 9, 0.2, 0.2)
    + shape("0,84! 40,70 86,86 104,112! 60,120 20,112 0,104! -20,112 -60,120 -104,112! -86,86 -40,70 0,84!", INK, 6)
    + { smug: line("-30,140 6,148 48,128", 10, 0.15, 0.15), grump: line("-40,150 0,134 40,150", 11, 0.15, 0.15), yell: shape(open, INK, 8) + inside(open, flat("-60,116! 60,116! 60,138! -60,138!", "#fff")), grin: shape("-44,130! 0,134 50,124! 36,162 0,166 -34,158!", "#fff", 9) + line("-40,146 4,150 44,140", 6, 0, 0) }[mouth]
    + (crown ? shape("-86,-178! -104,-280! -48,-232! 0,-306! 48,-232! 104,-280! 86,-178! 0,-194 -86,-178!", GRAY, 12) + oval(-104, -286, 13, 13, "#fff", 8) + oval(0, -312, 14, 14, "#fff", 8) + oval(104, -286, 13, 13, "#fff", 8) : "");
};
const boss = ({ thumb = 0, ...head }) => shape("-90,-10! -190,30 -300,80 -340,200 -356,440! 356,440! 340,200 300,80 190,30 90,-10!", GRAY) + shape("-84,-14! 84,-14! 60,120 0,250! -60,120 -84,-14!", "#fff", 11)
  + shape("-90,-10! -140,40 -150,120! -96,130! -120,170! -40,330 0,440! 20,300 0,250! -60,120 -90,-10!", INK, 8) + shape("90,-10! 140,40 150,120! 96,130! 120,170! 40,330 0,440! -20,300 0,250! 60,120 90,-10!", INK, 8)
  + limb("-66,40 -40,100 0,116 40,100 66,40", 30) + oval(0, 140, 36, 36) + text("$", 0, 156, 44) + line("-250,440 -244,330 -262,250", 10, 0.1, 0.4)
  + shape("356,440! 372,300 330,170! 250,150 214,210! 206,300 180,340 150,330! 130,400 160,440!", GRAY) + line("214,210 236,300 226,372", 9, 0.1, 0.4)
  + place(shape("20,-46! -30,-86 -84,-106! -124,-112 -136,-78 -112,-58! -70,-40 -20,0!", "#fff", 12) + line("-116,-98 -104,-88 -104,-74", 7) + shape("60,-52 76,0 60,54 10,64 -40,54 -56,0 -40,-50 10,-60", "#fff", 12) + line("-50,-22 -20,-26 -6,-22", 8) + line("-54,2 -22,0 -6,4", 8) + line("-48,28 -20,26 -4,28", 8), { x: 136 - thumb * 14, y: 296 - thumb * 12, s: 1.05, r: thumb * -5 })
  + place(bossHead(head), { y: -180, s: 1.09 });
const throne = () => shape("-330,470! -350,100 -330,-260 -220,-400 0,-440 220,-400 330,-260 350,100 330,470!", "#fff", 14) + shape("-268,470! -286,100 -270,-220 -180,-336 0,-370 180,-336 270,-220 286,100 268,470!", GRAY, 10) + [[-150, -190], [0, -240], [150, -190], [-200, -40], [200, -40]].map(([x, y]) => oval(x, y, 13, 13, "#fff", 8)).join("");
/** The boss on his back across the road, painted like a speed bump. squash 1 = round belly, 0.45 = driven over. */
function bossBump({ squash: q = 1, mouth = "grump" }) {
  const h = (v) => (-v * q).toFixed(1), belly = `-250,0! -262,${h(80)} -210,${h(150)} -100,${h(196)} 10,${h(206)} 130,${h(186)} 230,${h(130)} 330,${h(112)} 420,${h(108)}! 424,0!`;
  return shape(`400,${h(118)}! 430,${h(176)} 470,${h(180)} 486,${h(150)}! 494,${h(80)} 486,0! 400,0!`, INK, 10)
    + shape(belly, "#22201c") + inside(belly, [-300, -190, -80, 30, 140, 250, 360].map((x) => flat(`${x},10! ${x + 90},-230! ${x + 144},-230! ${x + 54},10!`, "#ffcf26")).join("")) + shape(belly, "none")
    + shape(`-150,${h(150)}! -120,${h(214)} -40,${h(236)} 40,${h(232)}! 74,${h(214)} 60,${h(184)}! -10,${h(182)} -70,${h(150)}!`, GRAY, 12) + shape(`110,${h(150)}! 100,${h(206)} 30,${h(240)} -50,${h(228)}! -80,${h(206)} -66,${h(178)}! 10,${h(182)} 50,${h(140)}!`, GRAY, 12)
    + place(oval(0, 0, 34, 28 * Math.max(q, 0.6)) + line("-14,-10 -18,4 -14,16", 6) + line("4,-12 0,4 4,18", 6), { x: -66, y: Number(h(202)) })
    + place(bossHead({ mouth, angry: 1, crown: 0 }), { x: -408, y: -124 * Math.max(q, 0.85), s: 0.8, r: -80 });
}

// ---------------- Shaz's car from the front, wheels on y=0, 760 wide ----------------
function car({ pose, bounce = 0 }, at, { shaz }) {
  const glass = "M-250 -350L-190 -630Q-184 -654 -156 -656H156Q184 -654 190 -630L250 -350Z", paint = "#3fb6a8", id = `ws${Math.round(at.x)}_${Math.round(at.y)}`;
  const S = `stroke="${BROWN}"`;
  return `<g stroke-linejoin="round">${[-300, 300].map((x) => `<rect x="${x - 62}" y="-150" width="124" height="150" rx="30" fill="#2b2523" ${S} stroke-width="12"/><path d="M${x - 40} -28H${x + 40}M${x - 40} -56H${x + 40}" stroke="#5a4d49" stroke-width="9"/>`).join("")}`
    + `<path d="M-300 -330L-226 -640Q-214 -690 -160 -694H160Q214 -690 226 -640L300 -330Z" fill="${paint}" ${S} stroke-width="13"/><clipPath id="${id}"><path d="${glass}"/></clipPath><path d="${glass}" fill="#dff3f7"/>`
    + `<g clip-path="url(#${id})">${place(shaz(pose), { x: 30, y: -196 + bounce, s: 0.425 })}<path d="M-120 -326A120 52 0 0 1 120 -326" fill="none" ${S} stroke-width="34"/><path d="M-120 -326A120 52 0 0 1 120 -326" fill="none" stroke="#5a4d49" stroke-width="16"/><path d="M-196 -640L-250 -480M-150 -640L-226 -420" stroke="#fff" stroke-width="13"/></g><path d="${glass}" fill="none" ${S} stroke-width="11"/>`
    + `<path d="M-306 -440Q-370 -452 -372 -404Q-370 -372 -300 -380Z" fill="${paint}" ${S} stroke-width="11"/><path d="M306 -440Q370 -452 372 -404Q370 -372 300 -380Z" fill="${paint}" ${S} stroke-width="11"/>`
    + `<path d="M-372 -100V-250Q-366 -346 -270 -356H270Q366 -346 372 -250V-100Q370 -84 350 -84H-350Q-370 -84 -372 -100Z" fill="${paint}" ${S} stroke-width="13"/><path d="M-250 -350Q0 -300 250 -350" fill="none" stroke="#2c8d82" stroke-width="10"/>`
    + [-270, 270].map((x) => `<circle cx="${x}" cy="-232" r="62" fill="#fff6cf" ${S} stroke-width="12"/><circle cx="${x}" cy="-232" r="34" fill="#fff" ${S} stroke-width="7"/>`).join("")
    + `<rect x="-172" y="-272" width="344" height="78" rx="34" fill="#2c4a47" ${S} stroke-width="10"/><path d="M-110 -268V-198M-56 -268V-198M0 -268V-198M56 -268V-198M110 -268V-198" stroke="#7fa8a3" stroke-width="9"/><rect x="-386" y="-166" width="772" height="62" rx="28" fill="#e9ecee" ${S} stroke-width="12"/><rect x="-104" y="-180" width="208" height="88" rx="12" fill="#fff" ${S} stroke-width="10"/>${text("SHAZ", 0, -114, 66, BROWN)}</g>`;
}

const juice = ({ tip = 0 }) => `<g transform="rotate(${tip} -46 0)"><path d="M18 -150L62 -286L104 -298" fill="none" stroke="${BROWN}" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 -150L62 -286L104 -298" fill="none" stroke="#e8464f" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><path d="M-62 -196L-46 0H46L62 -196Z" fill="#eaf6fb" fill-opacity=".85"/><path d="M-58 -150L-46 0H46L58 -150Q0 -136 -58 -150Z" fill="#ffa62b"/><path d="M-58 -150Q0 -136 58 -150Q0 -166 -58 -150Z" fill="#ffc766"/><path d="M-62 -196L-46 0H46L62 -196Z" fill="none" stroke="${BROWN}" stroke-width="10" stroke-linejoin="round"/><path d="M-36 -128L-28 -36" stroke="#fff" stroke-width="10" stroke-linecap="round"/></g>`;
const games = () => [0, 1, 2].map((i) => `<rect x="${-104 + [0, -10, 6][i]}" y="${-58 - i * 56}" width="208" height="56" rx="7" fill="${["#2f6fd0", "#4a8ae6", "#2f6fd0"][i]}" stroke="${BROWN}" stroke-width="9"/>${text(["DISCS", "GAME", "DISCS"][i], [0, -10, 6][i], -17 - i * 56, 38, "#fff")}`).join("") + oval(4, -182, 92, 20, "#dfe6f5", 9, 0, BROWN) + oval(4, -183, 20, 5, "#fff", 6, 0, BROWN);
const counter = ({ left = -60 }) => (left > 0
  ? `<path d="M${left + 40} 60H1100V1940H${left + 40}Z" fill="#c98a55" stroke="${BROWN}" stroke-width="10"/><path d="M${left} 0H1100V64H${left}Z" fill="#e2a972" stroke="${BROWN}" stroke-width="10" stroke-linejoin="round"/>${wood(`M${left + 110} 240h240M${left + 420} 320h260M${left + 130} 460h300`)}`
  : `<path d="M-20 0H1100V1940H-20Z" fill="#c98a55" stroke="${BROWN}" stroke-width="9"/><path d="M-20 0H1100V54H-20Z" fill="#e2a972" stroke="${BROWN}" stroke-width="9"/>${wood("M60 230h250M640 290h300M200 400h270M690 470h260")}`);
const road = () => `<g fill="none" stroke="#d6d6d6" stroke-width="9" stroke-linecap="round"><path d="M90 470Q80 420 134 416Q150 366 206 384Q262 366 276 420Q326 424 316 470Z"/><path d="M770 390Q762 350 806 346Q820 304 868 318Q914 304 926 350Q966 352 958 390Z"/><path d="M0 858Q90 770 210 800Q300 720 420 858M660 858Q760 740 880 790Q980 730 1080 800"/></g><path d="M0 860H1080" stroke="${GRAY}" stroke-width="8"/><path d="M430 860L-420 1940H1500L650 860Z" fill="#ececec"/><path d="M430 860L-420 1940M650 860L1500 1940" stroke="${INK}" stroke-width="11" fill="none"/><path d="M534 890L528 960H552L546 890ZM522 1010L512 1110H568L558 1010ZM504 1180L488 1330H592L576 1180ZM474 1640L452 1850H628L606 1640Z" fill="#fff" stroke="${GRAY}" stroke-width="5"/>`;
const roadsign = ({ top = "SPEED", bottom = "BUMP" }) => `<path d="M0 0V-520" stroke="${INK}" stroke-width="30"/><path d="M0 0V-520" stroke="${GRAY}" stroke-width="12"/><g transform="translate(0 -600) rotate(45)"><rect x="-150" y="-150" width="300" height="300" rx="30" fill="#ffcf26" stroke="${INK}" stroke-width="14"/></g>${text(top, 0, -612, 84)}${text(bottom, 0, -532, 84)}` + shape("-87,4! -64,-36 -44,-4! -26,-62 0,-6! 26,-62 44,-4! 64,-36 87,4!", "#fff", 14);
const bill = () => limb("-30,206 -8,130 0,40", 84, GRAY) + `<rect x="-120" y="-300" width="240" height="300" rx="8" fill="#fff" stroke="${INK}" stroke-width="12"/>` + text("BILL", 0, -206, 82) + line("-80,-168 80,-168", 10, 0, 0, GRAY) + line("-80,-134 40,-134", 10, 0, 0, GRAY) + text("$$$", 0, -58, 80, "#d3202b") + oval(0, 14, 58, 46, "#fff", 12) + line("-30,-14 -32,6 -24,24", 7) + line("-6,-20 -8,4 -2,26", 7) + line("20,-16 18,4 22,22", 7);
const bubble = ({ text: t = "", w = 720, h = 170, size = 76 }) => shape(`${-w / 2},0 ${-w * 0.36},${-h * 0.46} 0,${-h / 2} ${w * 0.36},${-h * 0.46} ${w / 2},0 ${w * 0.36},${h * 0.46} 60,${h * 0.5}! 30,${h * 0.5 + 70}! -20,${h * 0.5}! ${-w * 0.36},${h * 0.46}`, "#fff", 11) + String(t).split("|").map((q, i, l) => text(q, 0, (i - (l.length - 1) / 2) * size * 1.05 + size * 0.34, size)).join("");
const speed = ({ seed = 1, inner = 560, count = 22 }) => Array.from({ length: count }, (_, i) => {
  const a = (i + ((i * 7 + seed * 3) % 5) / 8) / count * 6.283, k = inner + ((i * 13 + seed * 5) % 7) * 22, at = (r, d) => `${(Math.cos(a + d) * r).toFixed(1)},${(Math.sin(a + d) * r).toFixed(1)}!`;
  return flat(`${at(k, 0)} ${at(1700, -0.018)} ${at(1700, 0.018)}`);
}).join("");

/** name -> how it draws, the settings it takes, and a line for the author. `kind: "set"` hides Shaz's waist. */
export const LIBRARY = Object.freeze({
  counter: { draw: counter, at: { x: 0, y: 1330 }, settings: { left: "number" }, note: "wooden counter filling the bottom. y = its top. Shaz stands behind it (its layer comes after his). left: only when something falls off its left end, e.g. 372, in a shot without Shaz" },
  road: { draw: road, at: { x: 0, y: 0 }, settings: {}, note: "empty road running away from us, horizon at y=860, with clouds and hills" },
  car: { draw: car, settings: { pose: "pose", bounce: "number" }, note: "Shaz driving toward us in his little car, wheels on y, 760 wide at s=1. pose = Shaz's pose (only head and shoulders show)" },
  cat: { draw: cat, settings: { eyes: "number", lx: "number", ly: "number", mouth: ["flat", "smirk", "talk"], paw: "point", tail: "number", hx: "number", hy: "number" }, note: "deadpan cat in a tie, sits on y, 590 tall at s=1. eyes 0 shut to 1 wide (0.62 = bored); lx/ly = where it looks (-22..22); paw [x,y] in picture coordinates = reaches left and touches that point, null = paw down; tail 0/1; hx/hy nudge the head" },
  boss: { draw: boss, settings: { mouth: ["smug", "grin", "grump", "yell"], angry: "number", crown: "number", thumb: "number" }, note: "made-up big shot in shades, moustache, suit and crown, from the chest up, thumb pointing at himself. His cut-off edge is at y+440: hide it behind a desk" },
  throne: { draw: throne, settings: {}, note: "big chair behind the boss" },
  bossBump: { draw: bossBump, settings: { squash: "number", mouth: ["smug", "grin", "grump", "yell"] }, note: "the boss lying across the road like a speed bump, 900 wide, ground at y" },
  juice: { draw: juice, settings: { tip: "number" }, note: "Shaz's glass of orange juice, base at y, 300 tall. tip = degrees it tips over its left edge" },
  games: { draw: games, settings: {}, note: "stack of game cases with a disc on top, 200 tall, base at y" },
  bill: { draw: bill, settings: {}, note: "a hand holding up a bill with $$$, 500 tall" },
  roadsign: { draw: roadsign, settings: { top: "text", bottom: "text" }, note: "yellow diamond road sign on a post, two short words, post on y, 810 tall (use s 0.5-0.7)" },
  sign: { at: { w: 300, h: 110, size: 70 }, draw: ({ text: t = "", w = 300, h = 110, size = 70, bg, fg }) => sign(t, w, h, size, { bg, fg }), settings: { text: "text", w: "number", h: "number", size: "number", bg: "color", fg: "color" }, note: "name plate or label centred on x,y; red with white letters unless you set bg/fg" },
  word: { at: { size: 150 }, draw: ({ text: t = "", size = 150, fill = INK }) => text(t, 0, 0, size, fill, 0, size * 0.12), settings: { text: "text", size: "number", fill: "color" }, note: "comic lettering such as CRASH! centred on x, bottom at y" },
  bubble: { at: { w: 720, h: 170, size: 76 }, draw: bubble, settings: { text: "text", w: "number", h: "number", size: "number" }, note: "speech bubble centred on x,y, its tail points down. | starts a new line" },
  speed: { draw: speed, settings: { seed: "number", inner: "number", count: "number" }, note: "burst of ink lines around x,y, leaving `inner` pixels empty; change seed every 2-4 frames to make it buzz" },
});
