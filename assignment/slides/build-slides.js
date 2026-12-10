// WolfNet mini-project slides (15 min). Native shapes so Canva keeps everything editable.
const pptxgen = require('pptxgenjs');
const React = require('react');
const ReactDOMServer = require('react-dom/server');
const sharp = require('sharp');
const gi = require('react-icons/gi');
const fa = require('react-icons/fa6');
// applyTheme writes the theme colours into the .pptx (pptxgenjs cannot). It comes from the pptx skill used to build
// this deck: set PPTX_APPLY_THEME to its apply_theme.js. Without it the deck still builds, in Office's stock colours.
const applyTheme = process.env.PPTX_APPLY_THEME ? require(process.env.PPTX_APPLY_THEME).applyTheme : null;

const OUT = process.argv[2] || 'WolfNet-slides.pptx';
const LOGO = require('path').join(__dirname, '../report/assets/logo.png');

const HEX = {
  night: '0F172A', ink: '1E293B', slate: '64748B', mist: 'E2E8F0', paper: 'F8FAFC', white: 'FFFFFF',
  moon: 'F59E0B', blood: 'DC2626', teal: '0D9488', violet: '7C3AED', green: '16A34A', sky: '0284C7',
};
const THEME = {
  name: 'WolfNet Night',
  headFontFace: 'Arial',
  bodyFontFace: 'Arial',
  colors: {
    dk1: HEX.night, lt1: HEX.white, dk2: HEX.ink, lt2: HEX.paper,
    accent1: HEX.moon, accent2: HEX.blood, accent3: HEX.teal, accent4: HEX.violet, accent5: HEX.green, accent6: HEX.sky,
    hlink: HEX.sky, folHlink: HEX.violet,
  },
};

async function icon(Comp, color, size = 256) {
  const svg = ReactDOMServer.renderToStaticMarkup(React.createElement(Comp, { color: '#' + color, size: String(size) }));
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return 'image/png;base64,' + buf.toString('base64');
}

(async () => {
  const pres = new pptxgen();
  pres.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5
  pres.title = 'WolfNet: a fault-tolerant Werewolf game on a 5-node cluster';
  pres.author = 'Đỗ Đăng Khoa, Nguyễn Phước Quý Bảo';
  pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
  const C = pres.SchemeColor;
  const W = 13.333;

  // ---------- layouts ----------
  pres.defineSlideMaster({
    title: 'Title dark',
    background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.8, y: 2.2, w: 8.5, h: 1.4, fontSize: 60, bold: true, color: C.background1, valign: 'bottom', align: 'left', margin: 0 }, text: '' } },
      { placeholder: { options: { name: 'body', type: 'body', x: 0.8, y: 3.75, w: 8.5, h: 1.2, fontSize: 24, color: C.background2, valign: 'top', align: 'left', margin: 0 }, text: '' } },
    ],
  });
  pres.defineSlideMaster({
    title: 'Content',
    background: { color: C.background1 },
    margin: [0.5, 0.6, 0.6, 0.6],
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontSize: 32, bold: true, color: C.text1, valign: 'middle', align: 'left', margin: 0 }, text: '' } },
      { text: { text: 'WolfNet · Distributed Systems mini-project', options: { x: 0.6, y: 7.0, w: 6, h: 0.3, fontSize: 10, color: HEX.slate, margin: 0 } } },
    ],
    slideNumber: { x: 12.2, y: 7.0, w: 0.5, h: 0.3, fontSize: 10, color: HEX.slate, align: 'right' },
  });
  pres.defineSlideMaster({
    title: 'Closing dark',
    background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontSize: 32, bold: true, color: C.background1, valign: 'middle', align: 'left', margin: 0 }, text: '' } },
    ],
    slideNumber: { x: 12.2, y: 7.0, w: 0.5, h: 0.3, fontSize: 10, color: HEX.slate, align: 'right' },
  });

  // ---------- helpers ----------
  const txt = (s, text, o) => s.addText(text, { isTextBox: true, fontSize: 16, color: C.text1, valign: 'top', margin: 0, ...o });
  const card = (s, x, y, w, h, fill = C.background2, name = 'card') =>
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.12, fill: { color: fill }, line: { color: fill }, objectName: name });
  const badge = async (s, Comp, x, y, d, bg, fg = HEX.white) => {
    s.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color: bg }, line: { color: bg } });
    s.addImage({ data: await icon(Comp, fg), x: x + d * 0.22, y: y + d * 0.22, w: d * 0.56, h: d * 0.56 });
  };
  const box = (s, x, y, w, h, text, fill, o = {}) => {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.08, fill: { color: fill }, line: { color: o.line || fill, width: o.lineW || 1 } });
    s.addText(text, { isTextBox: true, x, y, w, h, align: 'center', valign: 'middle', fontSize: o.fs || 14, bold: o.bold ?? true, color: o.color || HEX.white, margin: 0.05 });
  };
  const arrow = (s, x1, y1, x2, y2, color = HEX.slate, o = {}) =>
    s.addShape(pres.shapes.LINE, {
      x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.001, h: Math.abs(y2 - y1) || 0.001,
      flipH: x2 < x1, flipV: y2 < y1, line: { color, width: o.w || 2, endArrowType: 'triangle', dashType: o.dash || 'solid' },
    });
  const content = (title, section) => {
    const s = pres.addSlide({ masterName: 'Content', sectionTitle: section });
    s.addText(title, { placeholder: 'title' });
    return s;
  };

  // ================= 1. Title =================
  pres.addSection({ title: 'Opening' });
  {
    const s = pres.addSlide({ masterName: 'Title dark', sectionTitle: 'Opening' });
    s.addText('WolfNet', { placeholder: 'title' });
    s.addText('A fault-tolerant Werewolf game on a 5-node cluster', { placeholder: 'body' });
    txt(s, 'Distributed Systems · Mini-project', { x: 0.8, y: 5.0, w: 8.5, h: 0.4, fontSize: 16, color: HEX.mist });
    txt(s, [
      { text: 'Đỗ Đăng Khoa', options: { bold: true, color: HEX.white } }, { text: '  ·  2352554', options: { color: HEX.mist, breakLine: true } },
      { text: 'Nguyễn Phước Quý Bảo', options: { bold: true, color: HEX.white } }, { text: '  ·  2352100', options: { color: HEX.mist } },
    ], { x: 0.8, y: 5.5, w: 8.5, h: 0.9, fontSize: 18, paraSpaceAfter: 4 });
    s.addShape(pres.shapes.OVAL, { x: 9.4, y: 1.3, w: 3.2, h: 3.2, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: 'moon' });
    s.addImage({ data: await icon(gi.GiWolfHowl, HEX.night), x: 9.95, y: 1.85, w: 2.1, h: 2.1, altText: 'Howling wolf' });
    s.addImage({ path: LOGO, x: 11.9, y: 6.45, w: 0.7, h: 0.7, sizing: { type: 'contain', w: 0.7, h: 0.7 }, altText: 'HCMUT logo' });
    s.addNotes('(Khoa) Chào thầy/cô và các bạn. Nhóm em gồm Đỗ Đăng Khoa và Nguyễn Phước Quý Bảo. Đề tài là WolfNet: trò Ma Sói chạy trên một cụm 5 node, và ván chơi vẫn tiếp tục đúng khi node chết, mạng chậm hay bị chia. Trong 15 phút, nhóm tập trung vào ý tưởng và thiết kế, không đi vào code.');
  }

  // ================= 2. Problem =================
  {
    const s = content('Why Werewolf is a distributed-systems problem', 'Opening');
    const items = [
      [gi.GiCardRandom, C.accent4, 'Hidden state', 'Each player may see only their own role. Wolves see each other. The server must never leak a role.'],
      [fa.FaHourglassHalf, C.accent1, 'Phases with deadlines', 'A night ends when every role has acted or the timer runs out: a barrier across the cluster.'],
      [fa.FaSkullCrossbones, C.accent2, 'Crashes mid-game', 'The game master can die at any moment, even between two steps of the night. The game must go on.'],
      [fa.FaRepeat, C.accent3, 'Exactly once', 'Clients retry through another node. A vote or a kill must still count exactly once.'],
    ];
    for (let i = 0; i < 4; i++) {
      const x = 0.6 + i * 3.08, y = 1.7;
      card(s, x, y, 2.85, 4.2);
      await badge(s, items[i][0], x + 0.3, y + 0.35, 0.9, items[i][1]);
      txt(s, items[i][2], { x: x + 0.3, y: y + 1.45, w: 2.3, h: 0.8, fontSize: 20, bold: true, valign: 'bottom' });
      txt(s, items[i][3], { x: x + 0.3, y: y + 2.4, w: 2.3, h: 1.7, fontSize: 15, color: HEX.ink });
    }
    s.addNotes('(Khoa) Vì sao chọn Ma Sói? Vì nó có đủ bốn vấn đề kinh điển của hệ phân tán. Một: trạng thái ẩn, mỗi người chỉ được thấy vai của mình. Hai: pha có hạn chót, đêm kết thúc khi mọi vai đã hành động hoặc hết giờ, tức là một barrier trên toàn cụm. Ba: node điều phối (GM) có thể chết bất kỳ lúc nào, kể cả giữa hai bước của đêm. Bốn: client gửi lại lệnh qua node khác, nhưng một phiếu vẫn chỉ được tính một lần.');
  }

  // ================= 3. Core idea =================
  pres.addSection({ title: 'Design' });
  {
    const s = content('Core idea: one replicated log, one deterministic game', 'Design');
    txt(s, 'state = apply(log)', { x: 0.6, y: 1.45, w: 12.1, h: 0.7, fontSize: 30, bold: true, color: C.accent1, fontFace: 'Courier New' });
    // commands → GM → log cells → three nodes apply → same hash
    box(s, 0.6, 2.75, 2.1, 1.0, 'Player commands\njoin · act · vote', HEX.ink, { fs: 14 });
    arrow(s, 2.75, 3.25, 3.45, 3.25);
    box(s, 3.5, 2.75, 1.6, 1.0, 'GM\norders them', HEX.moon, { color: HEX.night, fs: 14 });
    arrow(s, 5.15, 3.25, 5.8, 3.25);
    const cells = ['1 Join', '2 Join', '3 Start', '4 Kill', '5 Vote', '…'];
    cells.forEach((c, i) => box(s, 5.85 + i * 0.95, 2.85, 0.9, 0.8, c, i === 5 ? HEX.mist : HEX.teal, { fs: 12, color: i === 5 ? HEX.ink : HEX.white }));
    txt(s, 'committed log (offset 1, 2, 3, …), on a majority of disks', { x: 5.85, y: 3.7, w: 5.7, h: 0.35, fontSize: 12, color: HEX.slate });
    for (let i = 0; i < 3; i++) {
      const y = 4.45 + i * 0.68;
      box(s, 5.85, y, 2.4, 0.55, `node ${[1, 3, 5][i]}: apply(entry)`, HEX.ink, { fs: 12 });
      arrow(s, 8.3, y + 0.27, 9.0, y + 0.27);
      box(s, 9.05, y, 2.5, 0.55, 'stateHash 9f3c…', HEX.green, { fs: 12 });
    }
    txt(s, [
      { text: 'Every node keeps the same log ', options: { bold: true, bullet: true } },
      { text: 'and runs the same pure game function on it.', options: { breakLine: true } },
      { text: 'No randomness outside the log: ', options: { bold: true, bullet: true } },
      { text: 'the role seed is written into GameStarted.', options: { breakLine: true } },
      { text: 'Rules are checked in apply, ', options: { bold: true, bullet: true } },
      { text: 'so every node accepts or rejects alike.' },
    ], { x: 0.6, y: 4.3, w: 4.9, h: 2.4, fontSize: 15, paraSpaceAfter: 10 });
    s.addNotes('(Khoa) Ý tưởng cốt lõi chỉ có một dòng: trạng thái bằng apply(log). Mọi lệnh của người chơi được GM xếp thứ tự thành một log, log được ghi trên đa số đĩa rồi mới commit. Mỗi node chạy cùng một hàm game thuần trên cùng log, nên 5 node luôn có cùng trạng thái, kiểm được bằng stateHash. Hai điều làm cho hàm này tất định: seed chia vai được ghi vào entry GameStarted, và luật game được kiểm trong apply chứ không ở GM, nên node nào cũng chấp nhận hay từ chối giống nhau.');
  }

  // ================= 4. Architecture =================
  {
    const s = content('Architecture: five identical nodes, one GM per term', 'Design');
    // clients
    for (let i = 0; i < 3; i++) box(s, 0.6, 1.7 + i * 0.85, 1.8, 0.62, ['Player A', 'Player B', 'Admin CLI'][i], i === 2 ? HEX.slate : HEX.violet, { fs: 13 });
    txt(s, 'Socket.IO / HTTP', { x: 0.6, y: 4.3, w: 1.9, h: 0.3, fontSize: 11, color: HEX.slate });
    // cluster frame
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 3.0, y: 1.5, w: 6.3, h: 4.9, rectRadius: 0.15, fill: { color: C.background2 }, line: { color: HEX.mist, width: 1 } });
    txt(s, 'Docker Compose cluster', { x: 3.2, y: 1.6, w: 4, h: 0.35, fontSize: 13, bold: true, color: HEX.slate });
    const pos = [[3.3, 2.2], [5.4, 2.2], [3.3, 4.9], [5.4, 4.9]];
    const ids = [1, 2, 3, 4];
    pos.forEach(([x, y], i) => box(s, x, y, 1.7, 0.8, `node ${ids[i]}\nbackup`, HEX.ink, { fs: 13 }));
    box(s, 7.4, 3.5, 1.7, 0.9, 'node 5\nGM, term t', HEX.moon, { color: HEX.night, fs: 13 });
    pos.forEach(([x, y]) => arrow(s, 7.4, 3.95, x + 1.7, y + 0.4, C.accent1, { w: 1.5 }));
    txt(s, 'AppendEntries / RequestVote over our own TCP RPC', { x: 3.3, y: 5.85, w: 4.0, h: 0.4, fontSize: 11, color: HEX.slate });
    arrow(s, 2.45, 2.0, 3.3, 2.55, HEX.violet);
    arrow(s, 2.45, 2.85, 3.3, 5.2, HEX.violet);
    box(s, 7.4, 5.55, 1.7, 0.65, 'Stats service', HEX.teal, { fs: 13 });
    arrow(s, 8.25, 4.45, 8.25, 5.5, C.accent3, { dash: 'dash' });
    // right column
    const pts = [
      ['Any node is an entry node.', ' A client talks to one node; that node forwards writes to the GM.'],
      ['One GM per term,', ' elected by a majority. Backups replicate its log.'],
      ['Quorum 3 of 5:', ' survives 2 crashed nodes.'],
      ['Stack:', ' TypeScript + NestJS; transport, election, replication written by us; Docker Compose.'],
    ];
    txt(s, pts.map(([b, r], i) => [{ text: b, options: { bold: true, bullet: true } }, { text: r, options: { breakLine: i < pts.length - 1 } }]).flat(),
      { x: 9.65, y: 1.6, w: 3.1, h: 4.9, fontSize: 15, paraSpaceAfter: 10 });
    s.addNotes('(Bảo) Kiến trúc: 5 node giống hệt nhau, chạy bằng Docker Compose. Client nối vào một node bất kỳ, gọi là node cửa ngõ; node đó chuyển lệnh ghi tới GM. Ở mỗi term có đúng một GM do đa số bầu; các node còn lại là backup, nhận log qua AppendEntries. Quorum là 3/5 nên cụm chịu được 2 node chết. Lớp transport, bầu cử và nhân bản nhóm tự viết trên TCP, không dùng thư viện Raft. Stats service là một dịch vụ riêng nhận kết quả ván bằng 2PC.');
  }

  // ================= 5. Command journey =================
  {
    const s = content("A command's journey: from click to commit", 'Design');
    const steps = [
      ['Send', 'Client sends nightAction {requestId, clientSeq} to its entry node', HEX.violet],
      ['Forward', 'Entry node forwards to the GM (retries for up to 5 s)', HEX.ink],
      ['Append', 'GM checks requestId, appends to log.jsonl, fsync', HEX.moon],
      ['Replicate', 'AppendEntries to all backups; 3 of 5 on disk = committed', HEX.teal],
      ['Apply', 'Every node applies the entry with the same game rules', HEX.green],
      ['Ack + publish', 'Entry node ACKs with the offset; events pushed by offset', HEX.sky],
    ];
    const w = 1.9, gap = 0.12;
    steps.forEach(([t, d, col], i) => {
      const x = 0.6 + i * (w + gap);
      s.addShape(pres.shapes.OVAL, { x: x + w / 2 - 0.35, y: 1.65, w: 0.7, h: 0.7, fill: { color: col }, line: { color: col } });
      txt(s, String(i + 1), { x: x + w / 2 - 0.35, y: 1.65, w: 0.7, h: 0.7, fontSize: 22, bold: true, color: col === HEX.moon ? HEX.night : HEX.white, align: 'center', valign: 'middle' });
      if (i < steps.length - 1) arrow(s, x + w / 2 + 0.4, 2.0, x + w + gap + w / 2 - 0.4, 2.0, HEX.mist);
      card(s, x, 2.6, w, 2.1);
      txt(s, t, { x: x + 0.15, y: 2.75, w: w - 0.3, h: 0.4, fontSize: 17, bold: true });
      txt(s, d, { x: x + 0.15, y: 3.2, w: w - 0.3, h: 1.6, fontSize: 13, color: HEX.ink });
    });
    card(s, 0.6, 5.25, 12.1, 1.45, C.text1);
    txt(s, [
      { text: 'Read-your-writes: ', options: { bold: true, color: HEX.moon } },
      { text: 'the entry node answers only when its own lastApplied ≥ the offset, so the player never sees the past after acting.', options: { color: HEX.white, breakLine: true } },
      { text: 'Clients drop events with an offset they have already seen: ', options: { bold: true, color: HEX.moon } },
      { text: 'a resend or a node switch never shows an event twice.', options: { color: HEX.white } },
    ], { x: 0.9, y: 5.4, w: 11.5, h: 1.2, fontSize: 15, valign: 'middle', paraSpaceAfter: 6 });
    s.addNotes('(Khoa) Đây là đường đi của một lệnh, ví dụ Sói bấm cắn. Một: client gửi lệnh kèm requestId và clientSeq tới node cửa ngõ. Hai: node đó chuyển tới GM, có thử lại tối đa 5 giây. Ba: GM kiểm requestId, ghi vào log và fsync. Bốn: nhân bản sang backup; khi 3/5 node đã ghi thì entry được commit. Năm: mọi node apply entry bằng cùng luật game. Sáu: node cửa ngõ trả ACK kèm offset và đẩy sự kiện cho client theo offset. Hai đảm bảo phía client: read-your-writes, và client bỏ sự kiện trùng offset nên không bao giờ thấy một sự kiện hai lần.');
  }

  // ================= 6. Election =================
  {
    const s = content('Choosing the GM: terms, fsynced votes, NoOp', 'Design');
    // state machine
    box(s, 0.8, 3.3, 2.0, 0.9, 'Backup', HEX.ink, { fs: 17 });
    box(s, 3.9, 1.7, 2.0, 0.9, 'Candidate', HEX.violet, { fs: 17 });
    box(s, 3.9, 4.9, 2.0, 0.9, 'GM', HEX.moon, { color: HEX.night, fs: 17 });
    arrow(s, 2.3, 3.25, 3.85, 2.3, HEX.slate);
    txt(s, 'no heartbeat for\n1.5–3 s (random)', { x: 1.2, y: 2.05, w: 2.3, h: 0.7, fontSize: 12, color: HEX.slate });
    arrow(s, 4.9, 2.65, 4.9, 4.85, HEX.slate);
    txt(s, 'votes from\n3 of 5', { x: 5.0, y: 3.4, w: 1.4, h: 0.7, fontSize: 12, color: HEX.slate });
    arrow(s, 3.85, 5.35, 2.3, 4.25, HEX.slate);
    txt(s, 'higher term seen, or\nno majority heard', { x: 1.0, y: 4.8, w: 2.6, h: 0.7, fontSize: 12, color: HEX.slate });
    const rules = [
      [fa.FaFloppyDisk, C.accent2, 'Vote is written to disk before replying', 'A node that crashes and restarts cannot vote twice in one term, so there can never be two GMs in a term.'],
      [fa.FaListCheck, C.accent3, 'Only an up-to-date log can win', 'A voter compares (lastLogTerm, lastLogOffset). A committed entry is never lost by an election.'],
      [fa.FaFlagCheckered, C.accent1, 'New GM commits a NoOp first', 'Entries of older terms become committed only through an entry of the current term.'],
      [fa.FaHeartPulse, C.accent4, 'Check-quorum', 'A GM that no longer hears a majority steps down: the minority side stops writing (CP).'],
    ];
    for (let i = 0; i < 4; i++) {
      const y = 1.55 + i * 1.33;
      await badge(s, rules[i][0], 7.0, y + 0.1, 0.75, rules[i][1]);
      txt(s, rules[i][2], { x: 7.95, y, w: 4.8, h: 0.4, fontSize: 16, bold: true });
      txt(s, rules[i][3], { x: 7.95, y: y + 0.42, w: 4.8, h: 0.8, fontSize: 13, color: HEX.ink });
    }
    s.addNotes('(Bảo) Bầu GM theo kiểu Raft. Backup không nghe heartbeat trong 1,5 đến 3 giây (ngẫu nhiên) thì thành Candidate, tăng term và xin phiếu; được 3/5 phiếu thì thành GM. Bốn quy tắc giữ an toàn. Phiếu được fsync trước khi trả lời, nên node khởi động lại không bầu hai lần trong một term. Chỉ log đủ mới mới thắng, nên entry đã commit không bị mất. GM mới commit NoOp trước khi phục vụ. Và check-quorum: GM không nghe được đa số thì tự xuống. Nhóm không dùng Bully vì Bully giả định mạng đồng bộ và bầu theo ID chứ không theo độ đầy đủ của log.');
  }

  // ================= 7. Log matching =================
  {
    const s = content('Log matching: an offset alone is not enough', 'Design');
    txt(s, 'Old GM (term 1) writes Vote(A) at offset 43, sends it only to N4, and dies. The new GM (term 2) writes NoOp at 43 and Vote(B) at 44.',
      { x: 0.6, y: 1.45, w: 12.1, h: 0.8, fontSize: 16, color: HEX.ink });
    const row = (label, y, cells) => {
      txt(s, label, { x: 0.6, y, w: 2.2, h: 0.8, fontSize: 15, bold: true, valign: 'middle' });
      cells.forEach(([t, col, fc], i) => box(s, 2.9 + i * 1.75, y, 1.65, 0.8, t, col, { fs: 13, color: fc || HEX.white }));
    };
    txt(s, 'offset', { x: 0.6, y: 2.35, w: 2.2, h: 0.3, fontSize: 12, color: HEX.slate });
    ['42', '43', '44'].forEach((o, i) => txt(s, o, { x: 2.9 + i * 1.75, y: 2.35, w: 1.65, h: 0.3, fontSize: 12, color: HEX.slate, align: 'center' }));
    row('Majority (N1–N3)', 2.7, [['t1 · Join', HEX.ink], ['t2 · NoOp', HEX.teal], ['t2 · Vote B', HEX.teal]]);
    row('N4 before', 3.7, [['t1 · Join', HEX.ink], ['t1 · Vote A', HEX.blood], ['', HEX.mist]]);
    row('N4 after', 4.7, [['t1 · Join', HEX.ink], ['t2 · NoOp', HEX.teal], ['t2 · Vote B', HEX.teal]]);
    card(s, 8.4, 2.7, 4.3, 2.8);
    txt(s, [
      { text: 'First draft: offsets only', options: { bold: true, color: HEX.blood, breakLine: true } },
      { text: 'N4 would append Vote B and keep Vote A: its state differs from the cluster.', options: { breakLine: true } },
      { text: ' ', options: { breakLine: true } },
      { text: 'Final design: (term, offset)', options: { bold: true, color: HEX.green, breakLine: true } },
      { text: 'N4 sees term 1 ≠ 2 at 43, truncates from 43 and copies the GM’s entries.' },
    ], { x: 8.65, y: 2.9, w: 3.85, h: 2.5, fontSize: 14 });
    card(s, 0.6, 5.85, 12.1, 0.85, C.text1);
    txt(s, 'Log matching property: same (term, offset) in two logs ⇒ identical logs up to that offset.', { x: 0.9, y: 5.85, w: 11.5, h: 0.85, fontSize: 16, bold: true, color: HEX.moon, valign: 'middle' });
    s.addNotes('(Bảo) Vì sao phải có term trong log? Đây là phản ví dụ làm hỏng bản thiết kế nháp đầu tiên. GM cũ term 1 ghi Vote A ở offset 43, chỉ kịp gửi cho N4 rồi chết. GM mới term 2 ghi NoOp ở 43 và Vote B ở 44. Nếu chỉ so offset, N4 sẽ nối Vote B mà vẫn giữ Vote A, trạng thái lệch khỏi cụm. Với log matching, N4 thấy offset 43 của mình mang term 1 khác term 2, nên cắt từ 43 và chép lại entry của GM. Tính chất: cùng term và offset thì hai log giống nhau tới đó.');
  }

  // ================= 8. Exactly once =================
  {
    const s = content('Exactly-once actions across a failover', 'Design');
    // timeline lanes
    const lanes = ['Client', 'Node 1 (entry)', 'Old GM', 'Node 2 (entry)', 'New GM'];
    lanes.forEach((l, i) => {
      const y = 1.6 + i * 0.85;
      txt(s, l, { x: 0.6, y: y, w: 1.9, h: 0.4, fontSize: 13, bold: true, color: HEX.ink });
      s.addShape(pres.shapes.LINE, { x: 2.5, y: y + 0.2, w: 4.9, h: 0, line: { color: HEX.mist, width: 1, dashType: 'dash' } });
    });
    const ev = (x, lane, t, col) => box(s, x, 1.6 + lane * 0.85 - 0.05, 1.5, 0.5, t, col, { fs: 11 });
    ev(2.55, 0, 'vote r-17', HEX.violet);
    ev(2.55, 1, 'forward r-17', HEX.ink);
    ev(2.55, 2, 'commit r-17 ✓', HEX.green);
    box(s, 4.2, 1.6 + 1 * 0.85 - 0.05, 1.2, 0.5, '✖ crash', HEX.blood, { fs: 11 });
    ev(4.2, 0, 'TIMEOUT', HEX.slate);
    ev(5.85, 0, 'resend r-17', HEX.violet);
    ev(5.85, 3, 'forward r-17', HEX.ink);
    ev(5.85, 4, 'found → old result', HEX.teal);
    const pts = [
      ['requestId', 'Every command carries one. The GM looks it up in the log before appending: a retry gets the first result, never a second entry.'],
      ['clientSeq', 'Increases per player. An older action that arrives late after a failover is rejected as STALE.'],
      ['Transient vs final', 'TIMEOUT, NOT_LEADER, NOT_READY → the client resends with the same requestId. Rule rejects are final.'],
    ];
    pts.forEach(([b, r], i) => {
      card(s, 7.8, 1.55 + i * 1.7, 4.9, 1.5);
      txt(s, b, { x: 8.05, y: 1.7 + i * 1.7, w: 4.4, h: 0.4, fontSize: 17, bold: true, color: i === 0 ? HEX.teal : i === 1 ? HEX.violet : HEX.moon });
      txt(s, r, { x: 8.05, y: 2.1 + i * 1.7, w: 4.4, h: 0.9, fontSize: 13, color: HEX.ink });
    });
    txt(s, 'Measured: 30% retries + GM killed → 0 duplicate requestIds in the log', { x: 0.6, y: 6.15, w: 6.9, h: 0.5, fontSize: 14, bold: true, color: HEX.green });
    s.addNotes('(Khoa) Exactly-once. Ví dụ: client gửi phiếu r-17, entry đã commit nhưng node cửa ngõ chết trước khi trả ACK. Client hết giờ và gửi lại r-17 qua node khác, có khi tới GM mới. GM tra requestId trong log, thấy đã có nên trả kết quả cũ, không ghi entry thứ hai. clientSeq chặn trường hợp ngược lại: một lệnh cũ đến muộn sau failover bị từ chối là STALE. Lý do tạm thời như TIMEOUT hay NOT_LEADER thì client gửi lại cùng requestId; lý do theo luật game là cuối cùng. Đo thực tế: 30% lệnh gửi lại cộng với kill GM, log không có requestId trùng nào.');
  }

  // ================= 9. Night barrier =================
  {
    const s = content('The night barrier: one result, even if the GM dies', 'Design');
    const seq = [
      ['50–52', 'Kill · Protect · Inspect', HEX.ink],
      ['53', 'PhaseClosed{all}', HEX.moon],
      ['✖', 'GM crashes before 54 commits', HEX.blood],
      ['54', 'NoOp (new GM, term 2)', HEX.teal],
      ['55', 'NightResolved: An survives', HEX.green],
    ];
    seq.forEach(([o, t, col], i) => {
      const x = 0.6 + i * 2.48;
      box(s, x, 1.65, 2.25, 1.25, `${o}\n${t}`, col, { fs: 13, color: col === HEX.moon ? HEX.night : HEX.white });
      if (i < seq.length - 1) arrow(s, x + 2.27, 2.27, x + 2.46, 2.27, HEX.slate);
    });
    txt(s, 'committed log of one night', { x: 0.6, y: 3.0, w: 6, h: 0.3, fontSize: 12, color: HEX.slate });
    const cols = [
      [fa.FaDoorClosed, C.accent1, 'Barrier as a log entry', 'The GM closes the phase when every living role has acted, or at the deadline. PhaseClosed fixes which actions count: those before it.'],
      [fa.FaRotateRight, C.accent3, 'recover() on every new GM', 'PhaseClosed without NightResolved in the log? Resolve the night again from entries < 53. Same entries, same pure function, same result.'],
      [fa.FaShieldHalved, C.accent5, 'One entry, all effects', 'NightResolved carries every death and the seer result together: no state where someone is “dead and saved”.'],
    ];
    for (let i = 0; i < 3; i++) {
      const x = 0.6 + i * 4.08;
      card(s, x, 3.55, 3.85, 2.75);
      await badge(s, cols[i][0], x + 0.25, 3.75, 0.7, cols[i][1]);
      txt(s, cols[i][2], { x: x + 1.1, y: 3.8, w: 2.6, h: 0.65, fontSize: 16, bold: true, valign: 'middle' });
      txt(s, cols[i][3], { x: x + 0.25, y: 4.65, w: 3.4, h: 1.9, fontSize: 13, color: HEX.ink });
    }
    s.addNotes('(Khoa) Barrier ban đêm. Khi mọi vai còn sống đã hành động, hoặc hết giờ, GM ghi PhaseClosed. Entry này chốt hành động nào được tính: những gì đứng trước nó. Nếu GM chết ngay sau đó, GM mới chạy recover(): thấy có PhaseClosed mà chưa có NightResolved thì giải lại đêm từ đúng các entry trước 53. Cùng entry, cùng hàm thuần nên ra cùng kết quả. Toàn bộ hệ quả của đêm nằm trong một entry NightResolved, nên không bao giờ có trạng thái vừa chết vừa được cứu. Đây là cách nhóm có tính nguyên tử mà không cần 2PC giữa các node.');
  }

  // ================= 10. Partition & restart =================
  {
    const s = content('Partitions and restarts', 'Design');
    // left: partition
    card(s, 0.6, 1.5, 6.0, 5.2);
    txt(s, 'Network split 2 | 3', { x: 0.85, y: 1.65, w: 5.5, h: 0.45, fontSize: 18, bold: true });
    box(s, 0.9, 2.35, 1.2, 0.7, 'N5 (old GM)', HEX.slate, { fs: 12 });
    box(s, 0.9, 3.25, 1.2, 0.7, 'N4', HEX.slate, { fs: 12 });
    s.addShape(pres.shapes.LINE, { x: 2.5, y: 2.2, w: 0, h: 2.0, line: { color: HEX.blood, width: 3, dashType: 'dash' } });
    box(s, 2.95, 2.35, 1.2, 0.7, 'N3: GM, term 2', HEX.moon, { color: HEX.night, fs: 12 });
    box(s, 4.35, 2.35, 1.0, 0.7, 'N1', HEX.ink, { fs: 12 });
    box(s, 4.35, 3.25, 1.0, 0.7, 'N2', HEX.ink, { fs: 12 });
    txt(s, [
      { text: 'Minority (2 of 5) cannot commit; its GM steps down and its players see “waiting for GM”.', options: { bullet: true, breakLine: true } },
      { text: 'Majority elects a new GM and keeps playing.', options: { bullet: true, breakLine: true } },
      { text: 'On heal, the old side truncates stray entries and catches up.', options: { bullet: true, breakLine: true } },
      { text: 'CAP: we choose consistency over availability.', options: { bullet: true, bold: true } },
    ], { x: 0.85, y: 4.3, w: 5.5, h: 2.3, fontSize: 14, paraSpaceAfter: 4 });
    // right: restart
    card(s, 6.75, 1.5, 5.95, 5.2);
    txt(s, 'A node restarts', { x: 7.0, y: 1.65, w: 5.5, h: 0.45, fontSize: 18, bold: true });
    const rs = [['snapshot.json', 'state at offset 55\n+ sha256(state)', HEX.violet], ['log.jsonl', 'replay 56 … 60', HEX.teal], ['catch up', 'from the GM\n→ same stateHash', HEX.green]];
    rs.forEach(([t, d, col], i) => {
      const x = 7.0 + i * 1.88;
      box(s, x, 2.35, 1.7, 1.45, `${t}\n${d}`, col, { fs: 12 });
      if (i < 2) arrow(s, x + 1.72, 3.07, x + 1.86, 3.07, HEX.slate);
    });
    txt(s, [
      { text: 'Term and vote are fsynced in meta.json; the log is append-only with fsync.', options: { bullet: true, breakLine: true } },
      { text: 'Snapshot = canonical JSON + hash; a bad hash stops the node instead of serving wrong state.', options: { bullet: true, breakLine: true } },
      { text: 'Measured: restart after 50 entries → caught up in about 2 s, same hash.', options: { bullet: true, bold: true } },
    ], { x: 7.0, y: 4.3, w: 5.5, h: 2.3, fontSize: 14, paraSpaceAfter: 4 });
    s.addNotes('(Bảo) Bên trái: chia mạng 2 và 3, GM cũ ở phía 2. Phía 2 node không đủ đa số nên không commit được; GM cũ tự xuống nhờ check-quorum, người chơi phía đó thấy đang chờ GM. Phía 3 node bầu GM mới và chơi tiếp. Khi nối lại, phía cũ cắt entry lạc và bắt kịp. Theo CAP, nhóm chọn nhất quán thay vì sẵn sàng. Bên phải: một node khởi động lại nạp snapshot (JSON chuẩn hoá kèm sha256), replay phần log sau snapshot, rồi bắt kịp từ GM. Hash sai thì node dừng chứ không phục vụ trạng thái sai.');
  }

  // ================= 11. Concepts =================
  {
    const s = content('Course concepts, used where they fit', 'Design');
    const head = (t) => ({ text: t, options: { bold: true, color: HEX.white, fill: { color: HEX.night } } });
    const rows = [
      [head('Concept'), head('Where in WolfNet'), head('Why there')],
      ['Consensus (Raft-style)', 'GM election + replicated log', 'One order of actions that survives crashes'],
      ['Logical clocks: offset, term, clientSeq', 'Ordering, fencing an old GM, stale actions', 'Physical clocks of 5 machines disagree'],
      ['Lamport clock', 'Merging the 5 nodes’ debug logs', 'Causal timeline for the demo, not for ordering game actions'],
      ['Two-phase commit', 'Game result → separate Stats service', 'Two independent parties; the decision is in the log, so a GM crash does not block'],
      ['RPC + pub/sub', 'Own TCP RPC between nodes; Socket.IO topics', 'game / player:<id> / wolves keep roles private'],
      ['Failure detection', 'Heartbeats, random timeouts, check-quorum', 'Cannot tell crashed from slow: only suspect (FLP)'],
    ];
    s.addTable(rows, {
      x: 0.6, y: 1.5, w: 12.1, colW: [3.3, 4.2, 4.6], fontSize: 14, color: HEX.ink, valign: 'middle',
      border: { type: 'solid', pt: 0.75, color: HEX.mist }, rowH: 0.62, margin: [0.06, 0.12, 0.06, 0.12],
      autoPage: false,
    });
    txt(s, 'Not 2PC between GM and backups: a majority quorum already gives atomic commit without blocking on one slow backup.',
      { x: 0.6, y: 6.05, w: 12.1, h: 0.6, fontSize: 14, italic: true, color: HEX.slate });
    s.addNotes('(Bảo) Bảng này nối khái niệm trong môn với chỗ dùng trong WolfNet. Đồng thuận kiểu Raft cho bầu GM và log. Đồng hồ logic: offset để xếp thứ tự, term để chặn GM cũ, clientSeq để bỏ lệnh cũ. Lamport chỉ dùng để gộp log debug của 5 node thành một dòng thời gian nhân quả, không dùng để xếp thứ tự hành động. 2PC dùng đúng chỗ: giữa cụm và Stats service, là hai bên độc lập; quyết định được ghi vào log nên GM chết không làm treo. Nhóm không dùng 2PC giữa GM và backup vì quorum đa số đã đủ và không bị một backup chậm chặn lại.');
  }

  // ================= 12. Results =================
  pres.addSection({ title: 'Results' });
  {
    const s = content('Results: tested by killing it', 'Results');
    const stats = [
      ['414', 'automated tests', '53 suites; cluster tests over 50 seeds with Raft invariants checked after every step', HEX.teal],
      ['114 ms', 'p95 command → ACK', '10 clients × 100 commands, no faults (target ≤ 200 ms)', HEX.sky],
      ['3.8 s', 'p95 failover', 'GM killed 10 times → first ACK from the new GM (target ≤ 5 s)', HEX.moon],
      ['0', 'duplicates, hash mismatches', '30% retries + GM kill; hash compared on 5 nodes after every phase', HEX.green],
    ];
    stats.forEach(([n, l, d, col], i) => {
      const x = 0.6 + i * 3.08;
      card(s, x, 1.6, 2.85, 3.5);
      txt(s, n, { x: x + 0.25, y: 1.8, w: 2.4, h: 1.1, fontSize: 44, bold: true, color: col === HEX.moon ? 'B45309' : col });
      txt(s, l, { x: x + 0.25, y: 2.95, w: 2.4, h: 0.7, fontSize: 16, bold: true });
      txt(s, d, { x: x + 0.25, y: 3.65, w: 2.4, h: 1.45, fontSize: 12, color: HEX.ink });
    });
    txt(s, [
      { text: 'Also passed: ', options: { bold: true } },
      { text: '2 nodes killed mid-game → game finishes · 2|3 partition → minority commits nothing · 500 ms delay on every link → no spurious election · finished game committed at Stats with 2PC.' },
    ], { x: 0.6, y: 5.5, w: 12.1, h: 0.9, fontSize: 15, color: HEX.ink });
    s.addNotes('(Bảo) Kết quả. 414 test tự động, trong đó test cụm chạy 50 seed, kiểm bất biến của Raft sau mỗi bước. Không lỗi: p95 từ lúc gửi tới ACK là 114 ms, mục tiêu 200. Kill GM 10 lần: p95 tới ACK đầu tiên của GM mới là 3,8 giây, mục tiêu 5. Gửi lại 30% lệnh cộng kill GM: không có lệnh trùng, và hash 5 node luôn khớp. Ngoài ra kill 2 node giữa ván, chia mạng, trễ 500 ms đều đạt, và 2PC ghi kết quả ván sang Stats.');
  }

  // ================= 13. Lessons + Q&A =================
  {
    const s = pres.addSlide({ masterName: 'Closing dark', sectionTitle: 'Results' });
    s.addText('What measuring taught us', { placeholder: 'title' });
    const ls = [
      ['RPC timeout < round trip', '500 ms timeout, 500 ms delay each way: every reply timed out → 152 elections in 5 minutes. Fixed: 1500 ms.', '152 → 0'],
      ['One lost message silenced a backup', 'The GM waited for a lost AppendEntries before the next heartbeat. Fixed: heartbeat on every tick (1% loss, 10 runs × 2 min).', '80 → 0'],
    ];
    ls.forEach(([t, d, n], i) => {
      const y = 1.55 + i * 1.75;
      card(s, 0.6, y, 8.0, 1.5, HEX.ink);
      txt(s, t, { x: 0.9, y: y + 0.15, w: 5.6, h: 0.45, fontSize: 18, bold: true, color: HEX.white });
      txt(s, d, { x: 0.9, y: y + 0.62, w: 5.6, h: 0.8, fontSize: 13, color: HEX.mist });
      txt(s, n, { x: 6.5, y: y + 0.2, w: 1.95, h: 1.1, fontSize: 30, bold: true, color: HEX.moon, align: 'right', valign: 'middle' });
    });
    txt(s, 'spurious elections, before → after', { x: 0.6, y: 5.0, w: 8, h: 0.3, fontSize: 11, color: HEX.mist });
    txt(s, [
      { text: 'Next', options: { bold: true, color: HEX.moon, breakLine: true } },
      { text: 'Vector clocks for debugging', options: { bullet: true, color: HEX.white, breakLine: true } },
      { text: 'A player-facing web client', options: { bullet: true, color: HEX.white } },
    ], { x: 0.6, y: 5.5, w: 8, h: 1.2, fontSize: 15, paraSpaceAfter: 4 });
    s.addShape(pres.shapes.OVAL, { x: 9.3, y: 1.7, w: 3.3, h: 3.3, fill: { color: C.accent1 }, line: { color: C.accent1 } });
    s.addImage({ data: await icon(gi.GiWolfHowl, HEX.night), x: 9.9, y: 2.3, w: 2.1, h: 2.1, altText: 'Howling wolf' });
    txt(s, 'Questions?', { x: 9.0, y: 5.3, w: 3.9, h: 0.8, fontSize: 36, bold: true, color: HEX.white, align: 'center' });
    s.addNotes('(Khoa) Điều nhóm học được là phải đo. Lần đo đầu, với trễ 500 ms mỗi chiều, RPC timeout 500 ms ngắn hơn một vòng đi về nên mọi reply đều hết giờ, cụm bầu lại 152 lần trong 5 phút, khoảng 30 lần mỗi phút; nâng lên 1500 ms thì còn 0. Sau đó lộ ra lỗi thứ hai: GM chờ một AppendEntries bị mất rồi mới gửi heartbeat tiếp, nên một gói mất làm backup tưởng GM chết; giờ heartbeat gửi ở mọi nhịp, 80 lần bầu thừa còn 0. Hướng tiếp: vector clock để debug và client web cho người chơi. Nhóm xin cảm ơn, mời thầy/cô và các bạn đặt câu hỏi.');
  }

  await pres.writeFile({ fileName: OUT });
  if (applyTheme) await applyTheme(OUT, THEME);
  else console.warn('PPTX_APPLY_THEME not set: theme colours not applied');
  console.log('wrote', OUT);
})().catch((e) => { console.error(e); process.exit(1); });
