import './price.css';
import type { CartItem, CodeResults, FoilMode, SavedSet, SavedSetSummary, SiteId, SiteResult } from './types';
import { MISSING_SITE_DATA, SITE_IDS, emptyResult } from './types';
import { RARITIES, RARITY_LABELS } from './rarity';
import { cartKey, mergeCart, parseInput, splitCodeField, wantParts } from './query';
import { buildReport, jpyToVnd, reportToCsv, summarize, type ReportRow } from './report';
import * as api from './api';

type NoticeKind = 'ok' | 'warn' | 'err' | 'info';

const MODE_LABELS: Record<FoilMode, string> = {
  cheapest: 'Tất cả (lấy rẻ nhất)',
  foilOnly: 'Chỉ Foil',
  nonFoilOnly: 'Chỉ không Foil',
};
const RARITY_OPTIONS: Array<[string, string]> = [
  ['', '— Bất kỳ —'],
  ['foil', '✨ Mọi bản Foil'],
  ['nonfoil', 'Không foil (bản thường)'],
  ...RARITIES.map((r): [string, string] => [r.code, `${r.code} · ${r.label}`]),
];
const STALE_AFTER_MS = 24 * 3600 * 1000;

// ---------- small helpers ----------

const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Only http(s) URLs may reach href/src (scraped data is untrusted). */
const safeUrl = (u: string): string => (/^https?:\/\//i.test(u) ? u : '');

const jpy = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `¥${n.toLocaleString('en-US')}`);
const vnd = (n: number | null): string => (n === null ? '—' : n.toLocaleString('vi-VN'));
const fmtTs = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso || '?' : d.toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
};
const defaultSetName = (): string => `Set ${new Date().toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;

const options = (list: Array<[string, string]>, selected: string): string =>
  list.map(([v, l]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(l)}</option>`).join('');

/**
 * "Check giá card" page: look up Japanese shop prices (Yuyutei / Bigweb / Toretoku) by card code.
 * One instance keeps its state while the user navigates elsewhere; `mount()` redraws it into a new element.
 */
export class PriceChecker {
  private root: HTMLElement | null = null;

  private cart: CartItem[] = [];
  private results: Record<string, CodeResults> = {};
  private resultsAt: Record<string, string> = {};
  private previous: Record<string, CodeResults> = {};
  private mode: FoilMode = 'cheapest';
  private rate = 150;

  private sets: SavedSetSummary[] = [];
  private currentSet: string | null = null;
  private pendingDelete: string | null = null;
  private pickedSet = '';

  private selectedCode: string | null = null;
  private progress: { done: number; total: number } | null = null;
  private notice: { kind: NoticeKind; text: string } | null = null;
  private staleNotes: string[] = [];
  private savePrompt = false;
  private saveName = '';
  private saveOverwrite = false;
  private saveRename = false;
  private interpretOpen = false;

  // ---------- lifecycle ----------

  mount(root: HTMLElement): void {
    this.root = root;
    root.innerHTML = this.skeleton();
    root.addEventListener('click', e => this.onClick(e));
    root.addEventListener('change', e => this.onChange(e));
    root.addEventListener('input', e => this.onInput(e));
    root.addEventListener('submit', e => this.onSubmit(e));
    root.addEventListener('toggle', e => {
      if ((e.target as HTMLElement).id === 'pcInterpret') this.interpretOpen = (e.target as HTMLDetailsElement).open;
    }, true);
    this.renderAll();
    void this.refreshSets();
  }

  private skeleton(): string {
    return `
      <div class="pc">
        <div>
          <div data-slot="sets"></div>
          <section>
            <h3>1. Thêm mã card</h3>
            <small>Mỗi dòng: mã (có thể kèm [a]/[b]), độ hiếm, số lượng. Độ hiếm gõ kiểu nào cũng được (UR, ウルトラレア, ｼｰｸﾚｯﾄ, secret...).</small>
            <form data-form="add" class="pc-row" style="margin-top:8px;" autocomplete="off">
              <input name="code" class="pc-grow" placeholder="RC04-JP001 / QCAC-JP007[b]" aria-label="Mã card" maxlength="60" required />
              <select name="rarity" aria-label="Độ hiếm">${options(RARITY_OPTIONS, '')}</select>
              <input name="qty" type="number" min="1" max="999" value="1" style="width:56px;" aria-label="Số lượng" />
              <button type="submit" class="pc-primary">➕ Thêm</button>
            </form>
            <details><summary>📋 Dán nhiều dòng cùng lúc</summary>
              <textarea name="paste" rows="5" placeholder="RC04-JP001 UR x2&#10;RC04-JP001 SR&#10;DUNE-JP001 foil&#10;RC04-JP002 x3" aria-label="Danh sách dán"></textarea>
              <div class="pc-row"><button data-action="add-paste">➕ Thêm vào danh sách</button></div>
            </details>
          </section>
          <div data-slot="cart"></div>
          <div data-slot="options"></div>
        </div>
        <div>
          <div data-slot="notice"></div>
          <div data-slot="report"></div>
        </div>
      </div>`;
  }

  private renderAll(): void {
    this.renderSets();
    this.renderCart();
    this.renderOptions();
    this.renderNotice();
    this.renderReport();
  }

  private slot(name: string): HTMLElement | null {
    return this.root?.querySelector<HTMLElement>(`[data-slot="${name}"]`) ?? null;
  }

  private say(kind: NoticeKind, text: string): void {
    this.notice = { kind, text };
    this.renderNotice();
  }

  // ---------- sections ----------

  private renderNotice(): void {
    const el = this.slot('notice');
    if (el) el.innerHTML = this.notice ? `<div class="pc-notice ${this.notice.kind}" role="status">${esc(this.notice.text)}</div>` : '';
  }

  private renderSets(): void {
    const el = this.slot('sets');
    if (!el) return;
    const picked = this.sets.some(s => s.name === this.pickedSet) ? this.pickedSet : (this.sets[0]?.name ?? '');
    this.pickedSet = picked;
    const list = this.sets.length
      ? `<select data-field="pick-set" class="pc-full" aria-label="Chọn set">${options(
          this.sets.map((s): [string, string] => [s.name, `${s.name} · ${s.itemCount} dòng · ${fmtTs(s.updatedAt)}`]), picked)}</select>
         <div class="pc-row" style="margin-top:6px;">
           <button data-action="open-set" title="Xem lại đúng giá lúc lưu, không gọi web">📂 Mở (giá đã lưu)</button>
           <button data-action="open-set-refresh" class="pc-primary" title="Mở set rồi tra lại giá hiện tại">🔄 Mở &amp; tra giá mới</button>
           <button data-action="ask-delete" class="pc-ghost">🗑️ Xoá set</button>
         </div>
         ${this.pendingDelete && this.sets.some(s => s.name === this.pendingDelete) ? `
           <div class="pc-notice warn">Xoá set '${esc(this.pendingDelete)}'? Không khôi phục được.
             <div class="pc-row" style="margin:6px 0 0;"><button data-action="confirm-delete" class="pc-primary">Xoá luôn</button><button data-action="cancel-delete" class="pc-ghost">Huỷ</button></div>
           </div>` : ''}`
      : '<small>Chưa có set nào. Sau khi tra giá, bạn có thể lưu lại để xem sau.</small>';
    el.innerHTML = `<section><h3>📁 Set đã lưu</h3>${list}${this.currentSet ? `<div class="pc-dim" style="margin-top:6px;">Đang mở set: <b>${esc(this.currentSet)}</b></div>` : ''}</section>`;
  }

  private renderCart(): void {
    const el = this.slot('cart');
    if (!el) return;
    const rows = this.cart.map((it, i) => `
      <tr>
        <td><input type="text" data-field="cart" data-idx="${i}" data-key="code" value="${esc(it.code)}" aria-label="Mã card" maxlength="60" /></td>
        <td><input type="text" data-field="cart" data-idx="${i}" data-key="want" value="${esc(it.want)}" placeholder="(rẻ nhất)" aria-label="Độ hiếm" maxlength="80" /></td>
        <td><input type="number" min="1" max="999" data-field="cart" data-idx="${i}" data-key="qty" value="${it.qty}" aria-label="Số lượng" /></td>
        <td><button class="pc-ghost" data-action="remove-item" data-idx="${i}" aria-label="Xoá dòng" title="Xoá dòng">✕</button></td>
      </tr>`).join('');
    el.innerHTML = `
      <section class="pc-cart">
        <h3>2. Danh sách</h3>
        ${this.cart.length ? `
          <div class="pc-scroll"><table><thead><tr><th>Mã card</th><th>Độ hiếm / Foil</th><th>SL</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
          <div class="pc-row" style="margin-top:8px;"><button class="pc-ghost" data-action="clear-all">🗑️ Làm lại từ đầu</button></div>`
          : '<small>Chưa có card nào.</small>'}
        <details id="pcInterpret"${this.interpretOpen ? ' open' : ''}><summary>ℹ️ App đang hiểu độ hiếm như thế nào?</summary>
          <div data-slot="interpret">${this.interpretHtml()}</div>
          <p class="pc-dim"><b>Bảng mã chuẩn</b> (gõ cách nào cũng được):</p>
          <div class="pc-scroll"><table><tbody>${RARITIES.map(r => `<tr><td>${esc(r.code)}</td><td>${esc(r.label)}</td><td class="wrap pc-dim">${esc([...new Set([...r.strong, ...r.weak])].join(', '))}</td></tr>`).join('')}</tbody></table></div>
        </details>
      </section>`;
  }

  /** "How does the app read my rarity text?" table, one row per cart line. */
  private interpretHtml(): string {
    const interpret = this.cart.map(it => {
      const { variant, foil, rest, code } = wantParts(it.want);
      const bits: string[] = [];
      if (foil === true) bits.push(rest ? 'foil' : 'Mọi bản foil');
      if (foil === false) bits.push(rest ? 'không foil' : 'Mọi bản không foil');
      if (code) bits.push(`${code} (${RARITY_LABELS.get(code)})`);
      else if (rest) bits.push(`⚠️ Không nhận ra '${rest}' — chỉ so khớp theo chữ`);
      return `<tr><td>${esc(it.code)}</td><td>${variant ? `[${esc(variant)}]` : ''}</td><td>${esc(it.want)}</td><td class="wrap">${esc(bits.join(' + ') || 'Bản rẻ nhất')}</td></tr>`;
    }).join('');
    return this.cart.length
      ? `<div class="pc-scroll"><table><thead><tr><th>Mã</th><th>Bản</th><th>Bạn nhập</th><th>App hiểu là</th></tr></thead><tbody>${interpret}</tbody></table></div>`
      : '';
  }

  private renderOptions(): void {
    const el = this.slot('options');
    if (!el) return;
    const busy = this.progress !== null;
    el.innerHTML = `
      <section>
        <h3>3. Tra giá</h3>
        <div class="pc-row"><label class="pc-grow">Lọc Foil cho dòng chưa ghi độ hiếm<br />
          <select data-field="mode" class="pc-full">${options(Object.entries(MODE_LABELS), this.mode)}</select></label></div>
        <div class="pc-row"><label>Tỷ giá: 1¥ = <input data-field="rate" type="number" min="0" step="5" value="${this.rate}" style="width:80px;" /> VNĐ</label></div>
        <button data-action="lookup" class="pc-primary pc-full"${this.cart.length && !busy ? '' : ' disabled'}>${busy ? '⏳ Đang tra giá...' : '🔍 Tra giá cả danh sách'}</button>
        ${busy ? `<div class="pc-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${this.progress!.total}" aria-valuenow="${this.progress!.done}"><div style="width:${this.progress!.total ? (100 * this.progress!.done) / this.progress!.total : 0}%"></div></div>
                  <small>Đã xong ${this.progress!.done}/${this.progress!.total}</small>` : ''}
      </section>`;
  }

  private renderReport(): void {
    const el = this.slot('report');
    if (!el) return;
    const rows = buildReport(this.cart, this.results, this.mode, this.previous);
    if (!rows.length) {
      el.innerHTML = '<section><h3>📊 Báo cáo</h3><small>Thêm mã card ở bên trái rồi bấm <b>Tra giá cả danh sách</b>.</small></section>';
      return;
    }
    const codes = [...new Set(this.cart.map(i => i.code))];
    const pending = codes.filter(c => !this.results[c]);
    const hasPrev = rows.some(r => r.previousJpy !== undefined);
    const summary = summarize(rows);
    const noPrice = rows.filter(r => r.cheapestJpy === null);
    const stamps = codes.map(c => this.resultsAt[c]).filter((t): t is string => !!t).sort();
    const age = stamps.length ? Date.now() - new Date(stamps[0]).getTime() : 0;

    const head = `<tr><th>Mã card</th><th>Độ hiếm</th><th class="num">SL</th>${SITE_IDS.map(s => `<th>${s}</th>`).join('')}<th class="num">Rẻ nhất (¥)</th>${hasPrev ? '<th class="num">Lần trước (¥)</th><th class="num">Chênh (¥)</th>' : ''}<th class="num">Trung bình (¥)</th><th class="num">Thành tiền (¥)</th>${this.rate > 0 ? '<th class="num">Thành tiền (VNĐ)</th>' : ''}<th>Các bản tìm thấy</th></tr>`;
    const body = rows.map(r => this.reportRow(r, hasPrev)).join('');

    const totalRows = summary.totals.map(t => `
      <tr><td>${t.site ? `Mua hết ở ${t.site}` : 'Mua mỗi card ở site rẻ nhất'}</td>
      <td class="num">${jpy(t.totalJpy)}</td>${this.rate > 0 ? `<td class="num">${vnd(jpyToVnd(t.totalJpy, this.rate))}</td>` : ''}
      <td class="num">${t.missing}</td></tr>`).join('');
    const best = summary.best
      ? `<div class="pc-notice ok">Rẻ nhất (đủ hết card): <b>${summary.best.site ? `Mua hết ở ${esc(summary.best.site)}` : 'Mua mỗi card ở site rẻ nhất'}</b> — ${jpy(summary.best.totalJpy)}${this.rate > 0 ? ` ≈ ${vnd(jpyToVnd(summary.best.totalJpy, this.rate))} VNĐ` : ''}</div>`
      : '';

    el.innerHTML = `
      <section>
        <h3>📊 Báo cáo</h3>
        ${pending.length ? `<div class="pc-notice warn">Chưa tra: ${esc(pending.join(', '))}. Bấm Tra giá để cập nhật.</div>` : ''}
        ${this.saveBox()}
        ${this.staleNotes.length ? `<div class="pc-notice warn">Không tra được giá mới (lỗi mạng/web), đang giữ GIÁ CŨ ở: ${esc(this.staleNotes.join(', '))}</div>` : ''}
        ${age > STALE_AFTER_MS ? `<div class="pc-notice warn">⏰ Giá này đã lấy cách đây ${Math.floor(age / 86_400_000)} ngày — giá trên web có thể đã đổi. Bấm <b>Tra giá</b> để cập nhật.</div>` : ''}
        ${stamps.length ? `<small>Giá lấy lúc ${esc(fmtTs(stamps[0]))}${stamps[0] !== stamps[stamps.length - 1] ? ` – ${esc(fmtTs(stamps[stamps.length - 1]))}` : ''}. Sửa số lượng / độ hiếm / tỷ giá sẽ tính lại ngay.</small>` : ''}
        <div class="pc-scroll" style="margin-top:8px;"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>
        ${noPrice.length ? `<div class="pc-notice warn" style="margin-top:8px;">${noPrice.length} dòng không có giá ở site nào (có thể gõ sai mã / sai độ hiếm): ${esc(noPrice.map(r => `${r.code} ${r.want}`.trim()).join(', '))}
          <div class="pc-row" style="margin:6px 0 0;"><button data-action="drop-noprice">🧹 Xoá ${noPrice.length} dòng không có giá</button></div></div>` : ''}
        <small>Mỗi ô site ghi <i>giá · độ hiếm của bản đó</i>. Bấm vào 1 dòng để xem chi tiết (hình, mọi phiên bản, link).</small>
      </section>
      ${this.detail()}
      <section>
        <h3>Tổng tiền</h3>
        <p><b>Tổng số card:</b> ${summary.totalCards} · <b>${summary.lines} dòng</b></p>
        <div class="pc-scroll"><table><thead><tr><th>Cách mua</th><th class="num">Tổng (¥)</th>${this.rate > 0 ? '<th class="num">Tổng (VNĐ)</th>' : ''}<th class="num">Thiếu (card)</th></tr></thead><tbody>${totalRows}</tbody></table></div>
        <small>'Thiếu' = số dòng site đó không có giá, nên tổng của site đó chưa đủ. So sánh các dòng có Thiếu = 0.</small>
        ${best}
        <div class="pc-row" style="margin-top:8px;"><button data-action="download-csv">⬇️ Tải báo cáo CSV</button></div>
      </section>`;
  }

  private reportRow(r: ReportRow, hasPrev: boolean): string {
    const cheapest = r.cheapestJpy;
    const sites = SITE_IDS.map(s => {
      const c = r.sites[s];
      const isBest = c.priceJpy !== null && c.priceJpy === cheapest;
      return `<td class="${isBest ? 'pc-best' : ''}">${c.priceJpy === null ? '—' : `${jpy(c.priceJpy)} · ${esc(c.label)}`}</td>`;
    }).join('');
    const diff = r.diffJpy ?? null;
    const prev = hasPrev
      ? `<td class="num">${jpy(r.previousJpy)}</td><td class="num ${diff ? (diff > 0 ? 'pc-up' : 'pc-down') : ''}">${diff === null ? '—' : `${diff > 0 ? '+' : ''}${diff}`}</td>`
      : '';
    return `<tr data-action="select-row" data-code="${esc(r.code)}" class="${r.code === this.selectedCode ? 'sel' : ''}">
      <td>${esc(r.code)}</td><td>${esc(r.want || '(rẻ nhất)')}</td><td class="num">${r.qty}</td>${sites}
      <td class="num">${jpy(cheapest)}</td>${prev}<td class="num">${jpy(r.averageJpy)}</td><td class="num">${jpy(r.subtotalJpy)}</td>
      ${this.rate > 0 ? `<td class="num">${vnd(jpyToVnd(r.subtotalJpy, this.rate))}</td>` : ''}
      <td class="wrap pc-dim">${esc(r.found)}</td></tr>`;
  }

  private detail(): string {
    const code = this.selectedCode;
    const res = code ? this.results[code] : undefined;
    if (!code || !res) return '';
    const links = SITE_IDS.map(s => {
      const r = res[s];
      const href = safeUrl(r.url);
      return `<div>${r.error ? `<div class="pc-notice err">${esc(s)}: ${esc(r.error.slice(0, 120))}</div>` : ''}${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="color:#f0d898;">Mở ${esc(s)} ↗</a>` : ''}</div>`;
    }).join('');
    const all = SITE_IDS.flatMap(s => res[s].rows.map(r => ({ site: s, ...r }))).sort((a, b) => a.priceJpy - b.priceJpy);
    const table = all.length
      ? `<div class="pc-scroll"><table><thead><tr><th>Hình</th><th>Website</th><th>Tên card</th><th>Độ hiếm</th><th>Bản</th><th>Foil</th><th class="num">Giá (¥)</th>${this.rate > 0 ? '<th class="num">Giá (VNĐ)</th>' : ''}<th>Tình trạng</th></tr></thead><tbody>
        ${all.map(r => {
          const img = safeUrl(r.imageUrl);
          return `<tr><td>${img ? `<img class="pc-thumb" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ''}</td><td>${r.site}</td><td class="wrap">${esc(r.name)}</td>
            <td>${esc(r.rarity || r.rarityRaw)}</td><td>${esc(r.variant)}</td><td>${r.foil === 'foil' ? 'Foil ✨' : r.foil === 'nonfoil' ? 'Không' : ''}</td>
            <td class="num">${jpy(r.priceJpy)}</td>${this.rate > 0 ? `<td class="num">${vnd(jpyToVnd(r.priceJpy, this.rate))}</td>` : ''}<td>${esc(r.condition)}</td></tr>`;
        }).join('')}</tbody></table></div>`
      : '<div class="pc-notice warn">Không thấy giá ở site nào. Mở trang để kiểm tra URL.</div>';
    return `<section><h3>Chi tiết ${esc(code)}</h3><div class="pc-row">${links}</div>${table}</section>`;
  }

  private saveBox(): string {
    const name = this.saveName.trim();
    const exists = this.sets.some(s => s.name === name);
    const overwrite = exists && name !== this.currentSet
      ? `<label><input type="checkbox" data-field="save-overwrite"${this.saveOverwrite ? ' checked' : ''} /> Ghi đè set cùng tên đã có</label>`
      : name && this.currentSet && name !== this.currentSet && !exists
        ? `<label><input type="checkbox" data-field="save-rename"${this.saveRename ? ' checked' : ''} /> Đổi tên set '${esc(this.currentSet)}' thành tên này (bỏ tên cũ)</label>`
        : '';
    const box = `
      ${this.savePrompt ? '<b>Tra giá xong. Bạn có muốn lưu set này để xem lại sau không?</b>' : ''}
      <div class="pc-row" style="margin-top:6px;"><input data-field="save-name" class="pc-grow" value="${esc(this.saveName)}" maxlength="100" placeholder="Tên set" aria-label="Tên set" /></div>
      ${overwrite}
      <div class="pc-row" style="margin-top:6px;"><button data-action="save-set" class="pc-primary">${name && name === this.currentSet ? '💾 Cập nhật set' : '💾 Lưu set'}</button>
        ${this.savePrompt ? '<button data-action="dismiss-save" class="pc-ghost">Không lưu</button>' : ''}</div>`;
    return this.savePrompt
      ? `<div class="pc-notice info" data-slot="savebox">${box}</div>`
      : `<details data-slot="savebox"><summary>💾 Lưu set này</summary>${box}</details>`;
  }

  // ---------- events ----------

  private onClick(e: Event): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!el || !this.root?.contains(el)) return;
    const idx = Number(el.dataset.idx);
    switch (el.dataset.action) {
      case 'add-paste': return this.addPasted();
      case 'remove-item': this.cart.splice(idx, 1); return this.cartChanged();
      case 'clear-all': return this.clearAll();
      case 'lookup': return void this.runLookup();
      case 'select-row': this.selectedCode = el.dataset.code ?? null; return this.renderReport();
      case 'drop-noprice': return this.dropNoPrice();
      case 'download-csv': return this.downloadCsv();
      case 'open-set': return void this.openSet(this.pickedSet, false);
      case 'open-set-refresh': return void this.openSet(this.pickedSet, true);
      case 'ask-delete': this.pendingDelete = this.pickedSet; return this.renderSets();
      case 'cancel-delete': this.pendingDelete = null; return this.renderSets();
      case 'confirm-delete': return void this.confirmDelete();
      case 'save-set': return void this.saveSet();
      case 'dismiss-save': this.savePrompt = false; return this.renderReport();
    }
  }

  private onSubmit(e: Event): void {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    if (form.dataset.form !== 'add') return;
    const data = new FormData(form);
    const { code, extra } = splitCodeField(String(data.get('code') ?? ''));
    if (!code) return;
    const want = [extra, String(data.get('rarity') ?? '')].filter(Boolean).join(' ');
    const qty = Math.min(Math.max(parseInt(String(data.get('qty') ?? '1'), 10) || 1, 1), 999);
    this.cart = mergeCart([...this.cart, { code, want, qty }]);
    form.reset();
    form.querySelector<HTMLInputElement>('[name=code]')?.focus();
    this.cartChanged();
  }

  private onChange(e: Event): void {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    switch (t.dataset.field) {
      case 'pick-set': this.pickedSet = t.value; this.pendingDelete = null; return this.renderSets();
      case 'mode': this.mode = t.value as FoilMode; return this.renderReport();
      case 'cart': return this.editCart(t as HTMLInputElement);
      case 'save-overwrite': this.saveOverwrite = (t as HTMLInputElement).checked; return;
      case 'save-rename': this.saveRename = (t as HTMLInputElement).checked; return;
    }
  }

  private onInput(e: Event): void {
    const t = e.target as HTMLInputElement;
    if (t.dataset.field === 'rate') {
      this.rate = Math.max(Number(t.value) || 0, 0);
      this.renderReport(); // options stay untouched so the input keeps focus
    } else if (t.dataset.field === 'save-name') {
      this.saveName = t.value; // no redraw while typing
    }
  }

  // ---------- cart ----------

  private cartChanged(): void {
    this.renderCart();
    this.renderOptions();
    this.renderReport();
  }

  private addPasted(): void {
    const area = this.root?.querySelector<HTMLTextAreaElement>('[name=paste]');
    if (!area) return;
    const items = parseInput(area.value);
    if (!items.length) return this.say('warn', 'Chưa có dòng nào được điền.');
    this.cart = mergeCart([...this.cart, ...items]);
    area.value = '';
    this.say('ok', `Đã thêm ${items.length} dòng vào danh sách.`);
    this.cartChanged();
  }

  private editCart(input: HTMLInputElement): void {
    const it = this.cart[Number(input.dataset.idx)];
    if (!it) return;
    const isCode = input.dataset.key === 'code';
    if (input.dataset.key === 'qty') it.qty = Math.min(Math.max(parseInt(input.value, 10) || 1, 1), 999);
    else if (input.dataset.key === 'want') it.want = input.value.trim();
    else {
      const { code, extra } = splitCodeField(input.value); // allows typing QCAC-JP007[b] straight into the code box
      if (!code) return this.cartChanged(); // emptied -> restore
      it.code = code;
      it.want = `${extra} ${it.want}`.trim();
    }
    const merged = mergeCart(this.cart);
    const structural = isCode || merged.length !== this.cart.length;
    this.cart = merged;
    if (structural) return this.cartChanged();
    // qty / rarity edits: leave the inputs alone so Tab keeps working; refresh only what depends on them
    const interpret = this.slot('cart')?.querySelector<HTMLElement>('[data-slot="interpret"]');
    if (interpret) interpret.innerHTML = this.interpretHtml();
    this.renderReport();
  }

  private clearAll(): void {
    this.cart = [];
    this.results = {};
    this.resultsAt = {};
    this.previous = {};
    this.currentSet = null;
    this.selectedCode = null;
    this.savePrompt = false;
    this.staleNotes = [];
    this.saveName = defaultSetName();
    this.renderAll();
  }

  private dropNoPrice(): void {
    const rows = buildReport(this.cart, this.results, this.mode);
    const drop = new Set(rows.filter(r => r.cheapestJpy === null).map(cartKey));
    this.cart = this.cart.filter(i => !drop.has(cartKey(i)));
    this.say('info', `Đã xoá ${drop.size} dòng không có giá.`);
    this.cartChanged();
  }

  private downloadCsv(): void {
    const rows = buildReport(this.cart, this.results, this.mode);
    const blob = new Blob(['\uFEFF' + reportToCsv(rows, this.rate)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bao-cao-gia.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- lookup ----------

  private async runLookup(): Promise<void> {
    if (this.progress || !this.cart.length) return;
    const codes = [...new Set(this.cart.map(i => i.code))];
    this.previous = Object.fromEntries(codes.filter(c => this.results[c]).map(c => [c, this.results[c]]));
    this.progress = { done: 0, total: codes.length * SITE_IDS.length };
    this.notice = null;
    this.renderNotice();
    this.renderOptions();
    const fresh: Record<string, Partial<Record<SiteId, SiteResult>>> = {};
    try {
      await api.lookup(codes, m => {
        if (m.type === 'result') (fresh[m.code] ??= {})[m.site] = m.result;
        else if (m.type === 'progress') {
          this.progress = { done: m.done, total: m.total };
          this.updateProgress();
        }
      });
    } catch (err) {
      this.progress = null;
      this.previous = {};
      this.renderOptions();
      return this.say('err', `Không tra được giá: ${(err as Error).message}. Server giá đã chạy chưa? (cd server && npm start)`);
    }

    const stale: string[] = [];
    for (const code of codes) {
      const old = this.results[code];
      const merged = {} as CodeResults;
      let allFresh = true;
      for (const site of SITE_IDS) {
        const res = fresh[code]?.[site] ?? emptyResult('Hết thời gian chờ');
        const o = old?.[site];
        if (res.error && o?.rows.length) { // network error but we have an older price: keep it
          merged[site] = o;
          allFresh = false;
          stale.push(`${code}/${site}`);
        } else merged[site] = res;
      }
      this.results[code] = merged;
      if (allFresh) this.resultsAt[code] = new Date().toISOString();
    }
    this.staleNotes = stale;
    this.progress = null;
    this.savePrompt = true;
    this.saveName = this.currentSet ?? defaultSetName();
    this.saveOverwrite = false;
    this.saveRename = false;
    this.renderOptions();
    this.renderReport();
  }

  private updateProgress(): void {
    const p = this.progress;
    const bar = this.root?.querySelector<HTMLElement>('.pc-bar > div');
    if (!p || !bar) return;
    bar.style.width = `${p.total ? (100 * p.done) / p.total : 0}%`;
    const label = bar.parentElement?.nextElementSibling;
    if (label) label.textContent = `Đã xong ${p.done}/${p.total}`;
  }

  // ---------- saved sets ----------

  private async refreshSets(): Promise<void> {
    try {
      this.sets = await api.listSets();
    } catch {
      this.sets = []; // server offline: the page still works for browsing, lookups will explain the error
    }
    this.renderSets();
  }

  private async openSet(name: string, refresh: boolean): Promise<void> {
    if (!name) return;
    let set: SavedSet;
    try {
      set = await api.getSet(name);
    } catch (err) {
      return this.say('err', `Không mở được set: ${(err as Error).message}`);
    }
    this.cart = mergeCart(set.items);
    this.results = {};
    for (const [code, per] of Object.entries(set.results)) {
      this.results[code] = Object.fromEntries(SITE_IDS.map(s => [s, per[s] ?? emptyResult(MISSING_SITE_DATA)])) as CodeResults;
    }
    this.resultsAt = { ...set.resultsAt };
    this.rate = set.rate;
    this.mode = set.mode;
    this.currentSet = name;
    this.saveName = name;
    this.savePrompt = false;
    this.pendingDelete = null;
    this.previous = {};
    this.staleNotes = [];
    this.selectedCode = null;
    this.renderAll();
    this.say(refresh ? 'info' : 'ok', `Đã mở set '${name}'. ` + (refresh ? 'Đang tra lại giá mới...' : 'Đây là GIÁ ĐÃ LƯU; bấm Tra giá để cập nhật giá mới.'));
    if (refresh) await this.runLookup();
  }

  private buildRecord(): SavedSet {
    const codes = new Set(this.cart.map(i => i.code));
    const now = new Date().toISOString();
    return {
      savedAt: now,
      updatedAt: now,
      rate: this.rate,
      mode: this.mode,
      items: this.cart.map(i => ({ ...i })),
      results: Object.fromEntries(Object.entries(this.results).filter(([c]) => codes.has(c))),
      resultsAt: Object.fromEntries(Object.entries(this.resultsAt).filter(([c]) => codes.has(c))),
    };
  }

  private async saveSet(): Promise<void> {
    const name = this.saveName.trim();
    if (!name) return this.say('warn', 'Hãy nhập tên set trước khi lưu.');
    const exists = this.sets.some(s => s.name === name);
    if (exists && name !== this.currentSet && !this.saveOverwrite) {
      return this.say('warn', `Đã có set tên '${name}'. Tick 'Ghi đè' hoặc đổi tên khác.`);
    }
    try {
      await api.putSet(name, this.buildRecord());
      const old = this.currentSet;
      if (this.saveRename && old && old !== name) await api.deleteSet(old).catch(() => {});
      this.currentSet = name;
      this.savePrompt = false;
      this.saveOverwrite = false;
      this.saveRename = false;
      await this.refreshSets();
      this.renderReport();
      this.say('ok', `Đã lưu set '${name}'.`);
    } catch (err) {
      this.say('err', `Không lưu được: ${(err as Error).message}`);
    }
  }

  private async confirmDelete(): Promise<void> {
    const name = this.pendingDelete;
    this.pendingDelete = null;
    if (!name) return;
    try {
      await api.deleteSet(name);
      if (this.currentSet === name) this.currentSet = null;
      await this.refreshSets();
      this.say('info', `Đã xoá set '${name}'.`);
    } catch (err) {
      this.say('err', `Không xoá được: ${(err as Error).message}`);
    }
  }
}
