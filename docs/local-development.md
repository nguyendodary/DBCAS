# Cấu hình và vận hành DBCAS

[Trang dự án](../README.md)

## Khởi động local

Cần Node.js 24 và Docker Desktop/Engine (Linux containers, Compose v2). Trên
Windows, SQL DML chạy trong sandbox ephemeral cần **WSL2** (CLI Docker qua WSL);
SELECT và phần còn lại chạy được với Docker Desktop thường.

```bash
git clone https://github.com/nguyendodary/DBCAS.git
cd DBCAS
git switch develop2
npm start
```

Clone mới không cần `.env` có sẵn; launcher tạo khóa JWT/mật khẩu DB ngẫu nhiên.
Chỉ sửa `.env` tại thư mục repo đang chạy lệnh. Với worktree liên kết, tạo riêng
tệp này từ `.env.example`; launcher không tự tạo môi trường thứ hai cho worktree.
Thay đổi tệp không tự cập nhật môi trường đã nạp trong container đang chạy.

Trên Windows, nếu `npm start` báo `Không đọc được group Docker socket`, CLI
Docker native không trả được GID của socket. Lấy GID qua WSL rồi thêm
`LOCAL_DOCKER_GID=<gid>` vào `.env` và chạy lại:

```bash
wsl -e docker run --rm --network none --entrypoint stat -v /var/run/docker.sock:/var/run/docker.sock postgres:17 -c "%g" /var/run/docker.sock
```

Khi GID đúng, `/readiness` trả `sandbox: true`. Không cần đặt biến này nếu
`npm start` tự dò được GID.

1. Mở http://localhost:18080 · API http://localhost:18000/docs · Mailpit UI http://localhost:18025 (SMTP localhost:11025).
2. Tài khoản demo: `admin@dbcas.local`, `learner@dbcas.local` (thêm `linh@dbcas.local`,
   `minh@dbcas.local`) · mật khẩu chung `Demo12345!`.
3. Demo có ngân hàng câu hỏi, CLO/khái niệm, ba người học và bốn bài lịch sử;
   không có đề dựng sẵn.

Hồ sơ demo (`DBCAS_DEMO_PROFILE`, ghép bằng dấu phẩy, ví dụ `writable,free-pro`):
`writable` mở DDL/DML trong sandbox; `free-pro` bật Free/Pro. Xem
[runbook demo](demo/README.md).

**Mật khẩu mặc định `change_me`, `Demo12345!` và `Admin123!` chỉ dùng cho demo
local.** Staging/production từ chối các mật khẩu công khai hiện tại và cũ, kể cả
trên tài khoản bị vô hiệu hóa; phải đổi trước khi chuyển DB demo sang triển
khai. Các khóa cấu hình cũng không được dùng lại giá trị demo. Chạy
`npm run secrets:scan` trước khi chia sẻ thay đổi; hook kiểm tra cả nội dung
đang stage.

Kiểm tra tên biến và định dạng key mà không in giá trị:

```bash
npm run env:check
npm run llm:check   # GET /models + 1 chat JSON; không in key
```

`npm run stop` dừng stack. `npm run reset` **xóa volume của project local** rồi
tạo lại demo; startup bình thường giữ dữ liệu đã sửa.

## AI

AI #1 (Prompt Builder) chỉ chuyển dữ liệu bài đã kết thúc thành **một prompt**
bằng template xác định, không chấm điểm. AI #2 (Evaluator) đánh giá và trả JSON,
đồng thời là provider sinh câu hỏi (Chế độ 2, bản nháp câu hỏi cho quản trị viên).
Không có key hoặc API lỗi thì dùng quy tắc/mẫu dự phòng, ghi rõ trên kết quả;
không cần key để chạy demo.

Khối AI trong `.env` chỉ có một bộ `LLM_*`: `LLM_API_KEY`, `LLM_BASE_URL`,
`LLM_MODEL` (tuỳ chọn `LLM_TIMEOUT_SECONDS`, `LLM_PROVIDER`). Đổi provider chỉ
bằng các biến này, không sửa code; dùng được mọi provider tương thích Chat
Completions (Mistral `https://api.mistral.ai/v1`, OpenAI `https://api.openai.com/v1`,
OpenRouter `https://openrouter.ai/api/v1`, Gemini, Groq...). `LLM_PROVIDER` không
phân biệt hoa/thường; giá trị lạ được coi là `openai_compatible` và ghi log cảnh
báo, không âm thầm tắt AI. Tham số tùy chọn bị provider từ chối (`response_format`,
`seed`, ...) được bỏ đúng tham số đó rồi thử lại. Với model suy luận trả nội dung
dạng nhiều phần (`thinking` + `text`), chỉ phần `text` được dùng làm câu trả lời.
Không commit `.env`; giao diện chỉ hiển thị trạng thái cấu hình.

Mỗi lần gọi provider được ghi một dòng `operating_cost` (model, loại tác vụ, số
token, kết quả). Để báo cáo có số tiền, đặt giá token USD/1 triệu token
`LLM_INPUT_USD_PER_MILLION`, `LLM_OUTPUT_USD_PER_MILLION`,
`LLM_CACHE_HIT_USD_PER_MILLION` (0 = chưa định giá; báo cáo đếm số lần gọi chưa
định giá) và tỷ giá `DEMO_USD_TO_VND` (mặc định 26000).

Nghiên cứu model local cho Prompt Builder đã dừng và không được triển khai;
xem [pipeline và quyết định](ai-pipeline.md).

### Sinh câu hỏi từ tài liệu (admin)

Luồng sinh câu hỏi có LLM không áp dụng mục tiêu 500 ms của request thường.
Mỗi yêu cầu phải **chọn rõ tài liệu**; hệ thống chỉ xếp hạng chunk của những
tài liệu được chọn, giới hạn 5.000 chunk đủ điều kiện và đặt thời gian chờ
câu truy vấn truy xuất là 5 s (quá hạn trả lỗi sạch, kết nối vẫn dùng lại
được). Công việc chạy ngoài luồng sự kiện, có giới hạn và hủy được khi client
ngắt kết nối. Tăng tốc bằng index/search tiền xử lý là thay đổi riêng, cần
được phê duyệt riêng.

Trước khi sinh, admin phê duyệt tài liệu phải gửi
`confirm_no_personal_data=true`; thời điểm và người phê duyệt được ghi qua
`approved_by`/`approved_at`. Khử nhận dạng chỉ là biện pháp tốt nhất và
**không đảm bảo loại bỏ được tên hay mọi dữ liệu cá nhân**, nên confirmation
của admin là bảo vệ chính.

Mỗi bản nháp có trường `citation_support` (`ok`|`weak`) kèm câu trích dẫn trên
API phê duyệt. Đây là cảnh báo tự động dựa trên độ trùng từ và kiểu mệnh đề
SQL; **con người là người cuối cùng kiểm tra** trích dẫn có hỗ trợ câu hỏi hay
không. Cảnh báo `weak` không tự động duyệt cũng không chặn phê duyệt.

## Free/Pro và báo cáo chi phí

Free/Pro bật bằng `FREE_PRO_ENABLED=true` (mặc định tắt; hồ sơ demo `free-pro`,
bản demo Render và kiểm thử E2E bật cờ này). Gói được lưu trong cơ sở dữ liệu:
`account.plan`, `account.pro_expires_at` và bảng `pro_purchase` (migration
090–092).

- **Free**: `FREE_MONTHLY_SESSION_LIMIT` bài mới mỗi tháng theo giờ Việt Nam
  (mặc định 10), áp dụng cho mọi bài người học tự bắt đầu (tiếp tục bài đang làm
  không tính). Hết lượt thì API trả 403 `free_limit_reached`.
- **Pro** có giá 99.000 đ cho 30 ngày, mở thêm Chế độ 2 và áp dụng hạn mức AI theo ngày.
  Gia hạn mở trong 7 ngày cuối và cộng 30 ngày vào ngày hết hạn; chuyển về Free
  có hiệu lực ngay; gói hết hạn tự về Free.
- API cho người học: `GET /api/v1/plan` (gói, số lượt Free đã dùng, lịch sử
  thanh toán), `POST /api/v1/plan/purchase`, `/renew`, `/cancel`. Mỗi
  `request_id` chỉ được xử lý một lần nên bấm xác nhận lặp lại không tạo thêm
  giao dịch. Quản trị viên không có gói.
- Khi cờ tắt: API gói trả 404 `plan_unavailable`, không có giới hạn số bài, giao
  diện ẩn thông tin gói và Chế độ 2 mở cho mọi người. Khi bật, backend kiểm tra
  quyền tạo câu hỏi AI và số bài Free trước khi bắt đầu phiên mới.

### Hạn mức AI của người học

Bật bằng `DBCAS_DEMO_PROFILE=free-pro` khi chạy `npm start`. Hạn mức mặc định cho mỗi tài khoản

| Gói | Tín dụng/ngày | Tín dụng/tháng | Ngân sách AI ước tính/tháng |
| --- | ---: | ---: | ---: |
| Free | 10 | 100 | 1.200đ |
| Pro | 100 | 3.000 | 36.000đ |

Cấu hình Free bằng `FREE_AI_DAILY_CREDITS` và `FREE_AI_MONTHLY_CREDITS`, Pro bằng
`AI_DAILY_CREDITS` và `AI_MONTHLY_CREDITS`. Mỗi tín dụng tương ứng 12 đồng chi phí
AI ước tính. Hạn mức ngày được đặt lại lúc 0 giờ Việt Nam, hạn mức tháng vào
0 giờ ngày 1. Đổi gói giữ nguyên lượng đã dùng trong kỳ và áp dụng trần mới.
Một kỳ Pro 30 ngày có thể trải qua 31 ngày lịch thuộc hai tháng, tương ứng
tối đa 37.200 đồng dự toán theo hạn mức ngày.

`GET /api/v1/plan` trả về hạn mức hai gói trong `ai_limits`, số dùng được
hôm nay trong `ai_credits_remaining` và số còn lại của tháng trong
`ai_monthly_remaining`. Khi chuyển từ phiên bản chỉ lưu số dư ngày, hệ thống
giữ số đã dùng của ngày gần nhất trong tháng nếu có.

Đây là ngân sách cho AI phía người học, chưa gồm thao tác quản trị, phúc khảo
do quản trị viên duyệt, hosting hay chi phí khác. Giá gói là doanh thu mô phỏng.

- Đặt đơn giá token và tỷ giá đúng với nhà cung cấp. Nếu thiếu đơn giá đầu
  vào hoặc đầu ra, hệ thống dừng gửi yêu cầu trả phí của người học.
- Trước mỗi lần gửi, kể cả thử lại và tạo trước câu hỏi, máy chủ giữ tín dụng
  theo kích thước dữ liệu và giới hạn đầu ra. Khi có số token thực tế, máy chủ
  tính lại và làm tròn lên. Nếu không xác định được chi phí, khoản giữ vẫn
  được tính. Kết quả lấy từ bộ nhớ đệm không tốn tín dụng.
- Nếu số dư thấp hơn dự toán, hệ thống có thể dùng ngân hàng câu hỏi hoặc
  chấm theo quy tắc. Tính năng giải thích bổ sung có thể tạm ngừng.
- Theo dõi hóa đơn thực tế và đặt thêm trần chi tiêu toàn hệ thống tại nhà
  cung cấp nếu được hỗ trợ. Hạn mức từng tài khoản không kiểm soát tổng số
  tài khoản, chênh lệch bảng giá hay phụ phí của nhà cung cấp.

**Thanh toán là giả lập: không kết nối cổng thanh toán và không trừ tiền.** Hộp thoại
chỉ chấp nhận thẻ thử nghiệm `4242 4242 4242 4242` (ngày hết hạn trong tương lai, CVC
3 chữ số bất kỳ) và từ chối mọi số thẻ khác. Dữ liệu thẻ chỉ được kiểm tra trong trình
duyệt: không gửi đi, không lưu, không ghi log, không có trong biên nhận và bị xóa khỏi
hộp thoại khi xác nhận hoặc đóng. Mỗi giao dịch vẫn là một dòng `pro_purchase`
(`simulated = true`). Màn hình chỉ ghi Free/Pro, không ghi chữ "demo"; README này
là nơi công bố việc chưa có thanh toán thật.

Trang quản trị **Chi phí** (`/admin/costs`) và API
`GET /api/v1/admin/financial-report?month=YYYY-MM` tổng hợp theo tháng (giờ Việt
Nam): doanh thu Pro mô phỏng, chi phí AI và hosting, số lần gọi AI chưa định giá
và chênh lệch; trang này cũng hiển thị gói hiện tại của từng tài khoản.

## Đăng nhập Google / GitHub (tùy chọn)

Đăng nhập và Đăng ký luôn có hai nút **Tiếp tục với Google/GitHub**. Chưa cấu
hình thì nút giải thích ngắn và hướng dẫn dùng email; demo vẫn hoạt động.
Các biến thật của dự án là `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_REDIRECT_URI`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
`GITHUB_REDIRECT_URI` (không có tiền tố `VITE_` hay `OAUTH_` cho thông tin ứng dụng).
Chỉ điền trong `.env` đã được git-ignore; không đưa secret vào frontend.

| Chạy local                    | Google callback                                            | GitHub callback                                            |
| ----------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| `npm start` (mặc định)        | `http://localhost:18080/api/v1/auth/oauth/google/callback` | `http://localhost:18080/api/v1/auth/oauth/github/callback` |
| API trực tiếp (cùng hostname) | `http://localhost:18000/api/v1/auth/oauth/google/callback` | `http://localhost:18000/api/v1/auth/oauth/github/callback` |
| Vite                          | `http://localhost:5173/api/v1/auth/oauth/google/callback`  | `http://localhost:5173/api/v1/auth/oauth/github/callback`  |

Compose mặc định dùng callback qua cổng web 18080 (hoặc `LOCAL_WEB_PORT`),
`FRONTEND_URL=http://localhost:18080`; API là 18000 (`LOCAL_API_PORT`). Dùng
callback trực tiếp thì điền đúng URI ở trên; giữ cùng `localhost`, không đổi
sang `127.0.0.1` giữa luồng. Bản Vite phải đặt `FRONTEND_URL` và hai URI theo 5173.

1. **Google:** trong Google Cloud chọn/tạo project, cấu hình consent/audience
   và test users nếu ứng dụng đang thử nghiệm; tạo OAuth client loại **Web
   application**, thêm đúng Google callback ở trên vào Authorized redirect URIs.
   Chép Client ID/Secret vào hai biến `GOOGLE_CLIENT_*`.
   [Hướng dẫn chính thức](https://developers.google.com/identity/protocols/oauth2/web-server#creatingcred).
2. **GitHub:** Settings → Developer settings → OAuth Apps → New OAuth App;
   Homepage URL `http://localhost:18080`, Authorization callback URL là GitHub
   callback ở trên. Tạo client secret, điền hai biến `GITHUB_CLIENT_*`.
   [Hướng dẫn chính thức](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app).
3. Chạy lại `npm start`; `/api/v1/auth/oauth/providers` chỉ công khai tên và
   trạng thái, không trả secret. Email đã được provider xác minh sẽ liên kết
   tài khoản hiện có; người mới nhận vai trò User. Handoff dùng một lần;
   phiên có refresh token xoay vòng và đăng xuất thu hồi phiên.

## Cơ sở dữ liệu, migration và sao lưu

DDL chuẩn ở `db/schema.sql`; nâng cấp cộng thêm trong `db/migrations/`
(001–028 và 090–092 cho Free/Pro và chi phí). `npm start` tự áp dụng migration
có checksum; không sửa migration đã áp dụng. Xem
[hướng dẫn nâng cấp](setup-and-migrations.md) và [cơ sở dữ liệu](database.md).

Trước khi áp dụng migration lên DB có dữ liệu, sao lưu bằng cấu hình kết nối
libpq của DB cần nâng cấp (thay `dbcas` nếu tên khác) và kiểm tra khả năng khôi phục:

```bash
pg_dump --dbname=dbcas --format=custom --file=dbcas-before-upgrade.dump
pg_restore --list dbcas-before-upgrade.dump
```

Không đưa mật khẩu vào dòng lệnh hoặc commit bản dump. Revert code không khôi
phục dữ liệu; dùng backup hoặc một migration sửa tiếp đã được duyệt. Lưu ý lịch
sử: migration **019** chuyển mọi assessment `published` sang `closed` (không xóa
hàng, session, bài nộp, điểm hay snapshot); migration 090–092 chỉ thêm cột/bảng.

## Demo công khai (Render + Neon)

Bản staging cho người đánh giá: web https://dbcas-demo.onrender.com, API
https://dbcas-demo-api.onrender.com. Triển khai từ nhánh `deploy/render-free`
(= `main` + tệp triển khai Render, `FREE_PRO_ENABLED='true'`); mỗi lần phát hành có
tag `demo-release-*`. Gói miễn phí sẽ ngủ sau 15 phút không có truy cập, lần mở
đầu cần 1–2 phút để khởi động. Cách tạo dịch vụ, dữ liệu demo và giới hạn:
[deploy/render/README.md](../deploy/render/README.md); triển khai, rollback và checklist
trước buổi demo: [RUNBOOK](agent/RUNBOOK.md#render-demo-deploy-and-rollback).

## Kiểm thử

```powershell
py -3.13 -m venv backend/.venv
backend/.venv/Scripts/python.exe -m pip install -r backend/requirements-dev.txt
backend/.venv/Scripts/python.exe backend/manage.py lint
backend/.venv/Scripts/python.exe backend/manage.py build
backend/.venv/Scripts/python.exe backend/manage.py test
npm --prefix frontend ci
npm --prefix frontend test -- --maxWorkers=2
npm --prefix frontend run build
npm --prefix frontend audit
npm run ui:contrast
npm run test:local
npm --prefix frontend exec playwright install chromium
npm --prefix frontend run test:practice -- --repeat-each=3
```

Linux/macOS dùng `.venv/bin/python`. Chạy tuần tự các gate dùng Docker
(backend → browser) để sandbox không tranh tài nguyên. Browser practice dùng
stack local đang chạy, tạo tài khoản kiểm thử riêng và khôi phục trạng thái demo sau
mỗi lượt; không xóa DB demo. Ảnh/JSON nằm trong `_review/practice-browser*`.

`npm run test:qa` kiểm tra bằng provider HTTP giả local có delay/errors; không
gọi dịch vụ trả phí. `npm --prefix frontend run test:e2e` là suite trên DB/sandbox
dùng một lần có kiểm tra ownership. CI (`Local quality gate`) chạy các gate
`secrets`, `backend` và `frontend-local` bắt buộc cho `main`.

## Logo và thương hiệu

Tên sản phẩm là **DBCAS**; dòng mô tả là **SKILL ANALYTICS**
(`nav.engineTagFull`). Logo chuẩn duy nhất nằm ở
[`frontend/public/brand/dbcas-mark.svg`](../frontend/public/brand/dbcas-mark.svg);
favicon, biểu tượng PWA và manifest trong cùng thư mục được sinh từ file này
bằng `npm --prefix frontend run brand:icons`. Khóa logo React dùng chung là
[`frontend/src/components/BrandLogo.jsx`](../frontend/src/components/BrandLogo.jsx).
Không thêm file logo SVG thứ hai và không gõ lại chữ DBCAS trong trang/component.
