# Price Check — chạy thế nào

Trang **Price Check** (nút 💴 trên header Card Gallery) tra giá card Yu-Gi-Oh theo mã trên
Yuyutei, Bigweb và Toretoku. Các site này chặn gọi trực tiếp từ trình duyệt (CORS) và Bigweb/Toretoku cần
trình duyệt ẩn, nên phần scrape chạy trong server Node nhỏ ở thư mục `server/`.

## Chạy
```bash
cd server
npm install
npm run install-browser   # tải Chromium cho Playwright (một lần)
npm start                 # http://127.0.0.1:8787
```
Rồi chạy Vite như bình thường. Thêm proxy trong `vite.config.ts` để trang gọi được server:
```ts
export default defineConfig({
  server: { proxy: { '/api/price': 'http://127.0.0.1:8787' } },
});
```
(hoặc đặt `VITE_PRICE_API=http://127.0.0.1:8787/api/price`; khi đó origin của app phải nằm trong
`PRICE_ALLOWED_ORIGINS`.)

Biến môi trường (tuỳ chọn): `PRICE_PORT`, `PRICE_HOST`, `PRICE_ALLOWED_ORIGINS` (mặc định
`http://localhost:5173,http://127.0.0.1:5173`), `PRICE_SETS_FILE` (mặc định `server/data/sets.json`),
`PRICE_CHROMIUM_PATH` (dùng Chromium có sẵn thay vì bản Playwright tải).

## Cấu trúc
- `src/price/` — logic dùng chung, không phụ thuộc DOM/Node: `rarity.ts` (bảng độ hiếm), `query.ts`
  (đọc dòng nhập, lọc, chọn giá rẻ nhất), `report.ts` (báo cáo, tổng tiền, CSV), `types.ts`.
- `src/price/PriceChecker.ts`, `api.ts`, `price.css` — giao diện.
- `server/` — `sites.ts` (cấu hình từng site), `parser.ts` (đọc HTML), `scraper.ts` (HTTP + Playwright, cache 10 phút),
  `sets.ts` (lưu set, tự đọc được file `saved_sets.json` của app Python cũ), `index.ts` (API).

## Test
`cd server && npm test` — so với kết quả của app Python gốc trên cùng dữ liệu (parser, độ hiếm, lọc, nhập liệu).

## Khác biệt so với app Python cũ
- Định dạng lưu set chuẩn hoá (khoá tiếng Anh, `foil` là `foil|nonfoil|unknown`, `mode` là mã). File cũ vẫn đọc được;
  `server/data/sets.json` đã được chuyển sẵn từ `saved_sets.json`.
- Trình duyệt ẩn dùng chung 1 instance (tối đa 4 trang song song) thay vì mỗi luồng 1 trình duyệt.
- Server chỉ nhận request từ origin của app, chỉ lắng nghe 127.0.0.1; dữ liệu cào được escape trước khi hiển thị.
- Parser bỏ qua chú thích HTML `<!-- -->` (bản Python có thể nhặt nhầm mã nằm trong comment).
- Chưa chuyển tab "Archetype" (tra bộ theo tên archetype từ fandom).
