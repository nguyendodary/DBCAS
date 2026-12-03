# Báo cáo load test bản demo Render + Neon

Ngày đo: 2026-12-02 22:50Z đến 2026-12-03 (giờ UTC).
Mục tiêu: tìm điểm sập của bản demo miễn phí để ghi vào tài liệu.
Phạm vi: chỉ đo. Không tối ưu, không đổi cấu hình, không nâng gói.

## Kết luận

| Kịch bản | Ổn định tới | Bắt đầu suy giảm | Sập ở | Nguyên nhân sập |
|---|---|---|---|---|
| (a) `/health` + `/readiness` | 10 người dùng | 25 (p95 6,3 s) | 100 (63 % lỗi 502) | Proxy Render trả 502 khi instance quá tải; hồi phục 9,6 s |
| (b) Đăng nhập rồi đọc dashboard | 10 người dùng | — | 25 (lỗi 502, đăng nhập 33 s) | 15 lượt đăng nhập cùng lúc: mỗi lượt băm bcrypt ≈ 2 s CPU trên 0,1 CPU |
| (b2) Chỉ đọc, đã đăng nhập trước | 25 người dùng | 50 (p95 9,2 s) | 100 (7–8 % lỗi 500) | Trần ≈ 9 request/s; lỗi 500 nghi do hết pool kết nối (chưa xác minh) |
| (c) Luồng làm bài đầy đủ | 5 người dùng | 10 (p95 15,9 s) | 25 (69 % lỗi 502) | **Hết RAM (vượt 512 MB)**, Render ghi sự kiện OOM; hồi phục 179 s |
| (d) SQL sandbox đồng thời | 5 người dùng | 10 (p95 5,7 s) | 25 (100 % lỗi 502 trong 12 s) | **Hết RAM (vượt 512 MB)**, Render ghi sự kiện OOM; không tự hồi phục (xem mục 5) |
| (e) Chấm AI | 5 bài nộp (chậm nhất 46 s) | 10 bài (chậm nhất 143 s) | không sập | Worker chấm tuần tự; không gặp giới hạn Mistral, không dùng phương án dự phòng |

**Tóm tắt cho tài liệu:** với người dùng làm bài thật (kịch bản c), bản demo
chịu ổn định tới **5** người dùng đồng thời, bắt đầu suy giảm ở **10** và sập ở
**25**. Với người dùng chỉ xem dashboard đã đăng nhập sẵn (b2), các mốc lần lượt
là **25**, **50** và **100**.

Hai lần sập nặng nhất (c, d) đều do instance vượt 512 MB RAM và bị Render dừng.
Nút thắt thứ hai là CPU: mỗi lượt đăng nhập hoặc đăng ký tốn khoảng 2 giây CPU
cho bcrypt.

## 1. Môi trường và phương pháp

| Thành phần | Cấu hình khi đo |
|---|---|
| API | Render Web Service gói Free, Docker, Singapore. Dashboard ghi giới hạn 512 MB và 0,15 CPU. Một tiến trình uvicorn (`WEB_CONCURRENCY=1`), commit triển khai `8696854` của nhánh `deploy/render-free` |
| SQL sandbox | PostgreSQL 17 cục bộ trong cùng container: `max_connections=25`, `shared_buffers=16MB`, `work_mem=2MB`. Dataset của học viên được tạo và xóa ở mỗi lần chạy |
| CSDL ứng dụng | Neon gói Free; pool SQLAlchemy 10 + overflow 20, `pool_timeout` 5 s |
| Chấm AI | Mistral gói miễn phí. Một worker nền xử lý lần lượt từng bài nộp |
| Máy đo | Một laptop Windows trên mạng gia đình tại Việt Nam, gọi HTTPS tới Render Singapore |
| Công cụ | Script riêng dùng asyncio + aiohttp: [`docs/load-test/scripts/load.py`](load-test/scripts/load.py) và [`cold.py`](load-test/scripts/cold.py) |

Cách đo:

- **Tải theo bậc 5 → 10 → 25 → 50 → 100**, mỗi bậc giữ 90 giây.
- **Người dùng ảo vòng kín:** mỗi người gửi request tiếp theo sau khi nhận phản
  hồi và nghỉ 1 giây ±20 %.
- **Làm nóng:** trước mỗi kịch bản, server được gọi cho tới khi `/readiness`
  báo `ready`.
- **Điều kiện dừng:**
  - quá 5 % lỗi 5xx, timeout hoặc lỗi kết nối trong 30 giây gần nhất;
  - p95 vượt 30 giây;
  - 3 lần liên tiếp `/health` không phản hồi;
  - một đợt lỗi dồn dập: ít nhất 15 request trong 6 giây và quá nửa số đó lỗi.
- **Trần chi phí:** tổng lượng dữ liệu 400 MB cho cả đợt đo; mỗi lần chạy tối đa
  20 phút; timeout mỗi request 60 giây.
- **Không tải tài nguyên tĩnh:** không gọi trang chủ hay file tĩnh. Trang lỗi 502
  (khoảng 218 KB) chỉ được đọc 4 KB rồi đóng kết nối.
- **Đăng nhập ngoài phép đo:** ở các kịch bản b2, c và d, bước đăng nhập (và với
  d, bước mở bài) chạy trước mỗi bậc và không tính vào số đo, để tách chi phí
  bcrypt.
- **Dữ liệu test:** 200 tài khoản học viên dùng một lần (`qa.load.*@dbcas.local`,
  mật khẩu ngẫu nhiên, không ghi ra log). Sau đợt đo, Neon được khôi phục về
  snapshot sạch.

Số liệu tóm tắt nằm trong [`docs/load-test/results/`](load-test/results/).

## 2. Số liệu từng kịch bản

Các cột thời gian tính bằng giây. "Lỗi" gồm 5xx, timeout và lỗi kết nối.

### (a) Đọc nhẹ: `/health`, `/readiness`

| Người dùng | Request/s | p50 | p95 | p99 | Lỗi | Mã |
|---|---|---|---|---|---|---|
| 5 | 4,18 | 0,156 | 0,495 | 0,897 | 0 % | 200×377 |
| 10 | 7,71 | 0,178 | 0,821 | 1,22 | 0 % | 200×695 |
| 25 | 6,57 | 1,125 | 6,306 | 7,116 | 0 % | 200×592 |
| 50 | 5,84 | 3,507 | 14,736 | 16,544 | 0,19 % | 200×525, 503×1 |
| 100 | 16,39 | 0,168 | 14,871 | 22,8 | **63,4 %** | 200×180, 502×312 |

- **Bậc 100:** dừng sau 30 giây. 312 lỗi 502 dồn trong khoảng 10 giây.
- **Hồi phục:** `/readiness` báo `ready` lại sau 9,6 giây, không có sự kiện OOM.
  Đây là proxy Render từ chối khi instance quá tải, không phải instance bị dừng.
- **`/readiness` chậm hơn `/health`:** p95 ở bậc 50 là 15,7 s so với 3,6 s, vì
  `/readiness` mở kết nối mới tới Neon và sandbox mỗi lần gọi.

### (b) Đăng nhập rồi gọi API đọc (`/auth/me`, lịch sử, thống kê, xếp hạng)

| Người dùng | Request/s | p50 | p95 | p99 | Lỗi | Thời gian đăng nhập (p50) |
|---|---|---|---|---|---|---|
| 5 | 3,94 | 0,088 | 0,341 | 9,318 | 0 % | 9,8 |
| 10 | 7,51 | 0,130 | 0,609 | 9,98 | 0 % | 11,4 |
| 25 | 1,64 | 9,674 | 33,165 | 33,175 | **8,9 % → 16,7 %** | 32,9 |

- **Bậc 25:** 15 người mới đăng nhập cùng lúc khiến CPU bận băm bcrypt. Mọi
  request khác phải chờ và proxy bắt đầu trả 502.
- **Hồi phục:** 0,4 giây sau khi dừng tải.

### (b2) Chỉ gọi API đọc, đã đăng nhập trước

| Người dùng | Đăng nhập trước (không đo) | Request/s | p50 | p95 | p99 | Lỗi | Mã |
|---|---|---|---|---|---|---|---|
| 25 | 47,5 s | 9,14 | 1,371 | 4,400 | 5,353 | 0 % | 200×826 |
| 50 | 109 s | 8,67 | 3,691 | 9,203 | 10,69 | 0,38 % | 200×781, 500×3 |
| 100 | 285 s | 9,29 | 7,854 | 11,102 | 12,676 | **7,1 % → 8,3 %** | 200×260, 500×20 |

- **Thông lượng:** dừng ở khoảng 9 request/s bất kể số người dùng, nên mỗi request
  chờ lâu hơn theo tỉ lệ thuận.
- **Lỗi 500 xuất hiện từ bậc 50,** nhiều nhất ở thống kê và xếp hạng. Giả thuyết:
  pool kết nối Neon (10 + 20) không đủ chỗ trong 5 giây `pool_timeout`. Giả
  thuyết này **chưa xác minh**, vì công cụ chỉ bắt đầu ghi nội dung lỗi từ sau
  b2.
- **Hồi phục:** 9,5 giây.

### (c) Luồng làm bài đầy đủ

Mỗi người dùng lặp lại vòng: tạo bài FIXED 3 câu (1 trắc nghiệm, 1 SQL, 1 tự
luận), mở đề, mở từng câu, chạy SQL trong sandbox, lưu nháp từng câu, rồi nộp
bài.

| Người dùng | Request/s | p50 | p95 | p99 | Lỗi | Mã |
|---|---|---|---|---|---|---|
| 5 | 1,68 | 0,571 | 9,205 | 14,531 | 0 % | 200×152 |
| 10 | 1,78 | 2,964 | 15,922 | 23,992 | 0 % | 200×161 |
| 25 | 1,41 | 4,425 | 42,651 | 42,756 | **69,1 %** | 200×21, 502×47 |

p50 / p95 theo từng bước:

| Bước | 5 người | 10 người | 25 người |
|---|---|---|---|
| Tạo bài (`/practice/start`) | 8,7 / 14,6 | 16,1 / 24,6 | 24,4 / 42,8 (38/38 lỗi 502) |
| Chạy SQL (`sql-run`) | 1,1 / 6,6 | 4,6 / 9,9 | 25,3 (1/2 lỗi 502) |
| Lưu nháp | 0,34 / 2,6 | 2,1 / 4,9 | 4,2 / 4,8 |
| Nộp bài | 2,8 / 7,3 | 7,9 / 12,0 | 13,5 / 29,1 (4/7 lỗi 502) |

- **Bậc 25:** dừng sau 48 giây vì lỗi 502 dồn dập.
- **Nguyên nhân:** Render ghi sự kiện **"Ran out of memory (used over 512MB)"**
  lúc 01:26Z và "Service recovered" lúc 01:29Z.
- **Hồi phục:** 178,7 giây, tính từ lúc dừng tải đến khi `/readiness` báo `ready`.
- **Bước chậm nhất là tạo bài,** ngay cả ở 5 người dùng.
- Trong 3 bậc có 47 bài được nộp. Mỗi bài đi vào hàng đợi chấm AI (xem e).

### (d) Chạy SQL sandbox đồng thời

Mỗi người dùng mở sẵn một bài chỉ có câu SQL (phần này không đo), rồi liên tục
chạy `SELECT 1 AS ok` qua `sql-run`. Mỗi lần chạy tạo rồi xóa một dataset trong
PostgreSQL cục bộ.

| Người dùng | Chuẩn bị (không đo) | Request/s | p50 | p95 | p99 | Lỗi | Kết quả |
|---|---|---|---|---|---|---|---|
| 5 | 22,5 s | 1,97 | 1,499 | 2,668 | 3,376 | 0 % | 178 lần chạy thành công |
| 10 | 52 s | 1,72 | 4,661 | 5,657 | 5,926 | 0 % | 157 lần chạy thành công |
| 25 | 244 s | 4,07 | 0,229 | 10,733 | 10,737 | **100 %** | 49 lỗi 502 trong 12 s, 3 lần chạy thành công |

- **Trần thông lượng:** khoảng 2 lần chạy SQL mỗi giây. Thêm người dùng chỉ làm
  thời gian chờ dài ra.
- **Nguyên nhân sập ở bậc 25:** Render ghi sự kiện **OOM (vượt 512 MB)** lúc
  23:28Z.
- **Không chạm `max_connections=25` của sandbox:** không thấy lỗi
  `sandbox_busy`, vì instance đã hết RAM trước.
- **Hồi phục:** xem mục 5.

### (e) Chấm AI

n bài nộp cùng lúc. Thời gian tính từ lúc nộp đến khi kết quả ở trạng thái
`ready`.

| Bài nộp đồng thời | p50 | Chậm nhất | Dùng phương án dự phòng | Trạng thái cuối |
|---|---|---|---|---|
| 1 | 20,7 s | 20,7 s | 0 | 1/1 `ready` |
| 3 | 31,1 s | 36,3 s | 0 | 3/3 `ready` |
| 5 | 29,5 s | 46,3 s | 0 | 5/5 `ready` |
| 10 | 106,3 s | 142,6 s | 0 | 10/10 `ready` |

- **Kết quả về lần lượt** vì worker nền gọi AI cho từng bài một (khoảng 10–20
  giây mỗi bài), nên thời gian chờ tăng gần tuyến tính theo số bài trong hàng
  đợi.
- **Không gặp giới hạn của Mistral:** không có lỗi 429 và không bài nào phải
  chuyển sang phương án dự phòng ở mức tải này.
- **Sau kịch bản (c):** 47 bài nộp xếp hàng; lúc 01:30Z còn 35 bài chờ chấm.

### (f) Cold start

Đo trên Neon sạch (4 tài khoản). Mỗi lần cách lần trước hơn 15 phút không có
request, để Render cho instance ngủ. Thời gian tính từ request đầu tiên tới khi
`/readiness` báo `ready`.

| Lần | Bắt đầu (UTC) | Nghỉ trước đó | Phản hồi đầu tiên | `/readiness` ready |
|---|---|---|---|---|
| 1 | 01:47:28 | 18 phút | 63,5 s | 63,5 s |
| 2 | 02:05:18 | 16,7 phút | 64,5 s | 64,5 s |
| 3 | 02:23:03 | 16,7 phút | 63,7 s | 63,7 s |

- **Ổn định:** cold start khoảng **64 giây** (63,5–64,5 s) với 4 tài khoản.
- **Phản hồi đầu tiên đã là `ready`:** proxy Render giữ request tới khi instance
  sẵn sàng, nên người dùng đầu tiên chờ khoảng 1 phút và không nhận lỗi.
- **Thời gian khởi động tăng theo số tài khoản** (xem mục 5).

## 3. Băng thông và chi phí

- **Công cụ ước tính:** khoảng 82 MB cho cả đợt đo, gồm đăng ký tài khoản, các
  kịch bản a–e và lần đo hồi phục.
- **Dashboard Render:** băng thông ra của dịch vụ API trong tháng là 192 MB trên
  hạn mức 5 GB. Con số này gồm cả các lần triển khai và kiểm tra trước đó.
- **Chi phí:** 0 đồng. Không nâng gói, không cần thẻ.

## 4. Giới hạn của phép đo

- **Một máy, một mạng, một vùng:** chỉ đo từ một laptop trên mạng gia đình tại
  Việt Nam tới Render Singapore. Độ trễ mạng (khoảng 0,1 s) và giới hạn kết nối
  của máy đo có trong mọi con số. Không đo được tải phân tán từ nhiều nơi.
- **Gói miễn phí:** Render free (512 MB RAM, CPU chia sẻ 0,1–0,15) và Neon free.
  Kết quả chỉ áp dụng cho cấu hình này; gói trả phí hoặc nhiều tiến trình sẽ cho
  số khác.
- **Không xem được RAM/CPU theo thời gian:** gói free của Render không có biểu đồ
  này. Nguyên nhân OOM lấy từ trang Events của Render.
- **Mô hình người dùng đơn giản:** người dùng ảo vòng kín, nghỉ cố định 1 s ±20 %,
  không mô phỏng thời gian suy nghĩ thật của học viên (vài chục giây mỗi câu).
  100 người dùng ảo ở đây tạo tải nặng hơn nhiều so với 100 học viên thật.
- **Tài khoản mới, lịch sử trống:** các truy vấn lịch sử, thống kê và xếp hạng
  trên tài khoản nhiều dữ liệu sẽ chậm hơn.
- **Băng thông chỉ là ước tính:** công cụ tính kích thước thân phản hồi cộng
  khoảng 450 byte header cho mỗi request.
- **Nguyên nhân lỗi 500 ở b2 chưa xác minh.**
- **Kịch bản d dừng sớm:** chưa đo lại bậc 25 sau khi khôi phục, nên không biết
  sandbox có chạm `max_connections` trước khi hết RAM hay không.
- **Chấm AI chỉ thử tới 10 bài đồng thời** để tránh giới hạn của gói Mistral miễn
  phí.

## 5. Phát hiện: thời gian khởi động tăng theo số tài khoản

Sau lần OOM ở kịch bản (d) lúc 23:28Z, API **không tự hồi phục** trong gần 2
giờ.

- **Diễn biến:** instance mới chạy xong migration nhưng kẹt ở bước
  "Waiting for application startup".
- **Nguyên nhân:** khi khởi động, `validate_deployment_accounts` (gọi trong
  `backend/app/main.py`) so khớp mật khẩu của **mọi** tài khoản với 3 mật khẩu
  demo bằng bcrypt.
  - Lúc đó Neon có 204 tài khoản, tức 612 lần bcrypt.
  - Mỗi lần khoảng 2 giây ở 0,1–0,15 CPU, nên riêng bước này mất khoảng 20 phút.
  - Từ 00:48Z đến 01:12Z, `/health` không trả lời một lần nào. Sau đó log của
    instance biến mất mà không có dòng báo khởi động xong.
- **Khắc phục:** chủ dự án đồng ý khôi phục Neon về snapshot sạch (4 tài khoản)
  lúc 01:14Z. API báo `ready` lúc 01:19:30Z.
  - Tổng thời gian gián đoạn khoảng **1 giờ 51 phút**.
  - Thời gian từ request đầu tiên tới `ready` sau khi khôi phục là 306,7 s.
- **Đối chiếu:** lần OOM ở kịch bản (c), khi Neon có 29 tài khoản, hồi phục trong
  khoảng 3 phút.

Hệ quả cho bản demo: thời gian khởi động và hồi phục sau sự cố tăng tuyến tính
theo số tài khoản. Ước tính khoảng **6 giây cho mỗi tài khoản** trên gói free.
Với khoảng 50 học viên đăng ký, mỗi lần cold start sẽ thêm khoảng 5 phút.
Báo cáo này chỉ ghi nhận, không sửa (xem [BACKLOG](agent/BACKLOG.md)).
