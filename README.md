<p align="center">
  <img src="frontend/public/brand/dbcas-mark.svg" width="72" alt="">
</p>

# DBCAS · Đánh giá năng lực cơ sở dữ liệu

DBCAS giúp người học xác định kiến thức cần ôn qua bài trắc nghiệm, truy vấn SQL và tự luận. Hệ thống chạy SQL trong môi trường PostgreSQL biệt lập, đối chiếu kết quả từng khái niệm với mức chuẩn và gợi ý thứ tự ôn tập.

[Hướng dẫn sử dụng](docs/learner-and-admin-manual.md) · [Kiến trúc hệ thống](docs/architecture.md) · [Tài liệu kỹ thuật](docs/README.md) · [Đóng góp](CONTRIBUTING.md)

## Chạy thử trên máy cá nhân

Cài **Git**, **Node.js 24** và **Docker Compose v2**. Khởi động Docker ở chế độ Linux containers. Bản demo chạy được khi chưa có khóa API của nhà cung cấp AI.

```sh
git clone https://github.com/nguyendodary/DBCAS.git
cd DBCAS
npm start
```

Lần chạy đầu, `npm start` tạo tệp `.env`, dựng các dịch vụ và nạp dữ liệu mẫu. Khi ứng dụng sẵn sàng, mở [DBCAS](http://localhost:18080) và đăng nhập bằng mật khẩu demo `Demo12345!`.

| Vai trò | Email | Thao tác gợi ý |
| --- | --- | --- |
| Người học | `learner@dbcas.local` | Mở [Lịch sử](http://localhost:18080/history), chọn một bài và xem điểm theo khái niệm. |
| Quản trị viên | `admin@dbcas.local` | Mở [Ngân hàng câu hỏi](http://localhost:18080/admin/questions), lọc theo chủ đề và xem chi tiết câu hỏi. |

Dùng `npm run stop` để dừng và giữ dữ liệu. Chạy lại bằng `npm start`.

> [!WARNING]
> `npm run reset` xóa dữ liệu của bản demo trên máy và tạo lại dữ liệu mẫu. Chỉ dùng tài khoản và mật khẩu demo trong môi trường phát triển.

## Cách đánh giá

| Chế độ | Cách chọn câu hỏi | Công bố kết quả |
| --- | --- | --- |
| **1 · Đề cố định** | Hệ thống chọn câu hỏi từ ngân hàng đã kiểm chứng theo cấu hình bài kiểm tra. | Tự động sau khi chấm xong. Người học có 7 ngày kể từ khi công bố để yêu cầu phúc khảo. |
| **2 · Đề thích ứng** | AI tạo từng câu hỏi cho một khái niệm và điều chỉnh độ khó theo câu trả lời trước đó. | Quản trị viên kiểm tra và duyệt trước khi công bố. |

Khi phúc khảo bài tự luận, quản trị viên có thể điều chỉnh điểm từng tiêu chí và ghi lý do. DBCAS lưu các phiên bản kết quả để đối chiếu và dùng điểm đang công bố trong báo cáo.

## Phát triển

DBCAS tổ chức backend theo mô-đun trong một ứng dụng FastAPI. Giao diện React hỗ trợ tiếng Việt và tiếng Anh.

| Thành phần | Công nghệ và tài liệu |
| --- | --- |
| [Giao diện](frontend/) | React, Vite, Tailwind CSS |
| [API](backend/app/) | Python 3.13, FastAPI, SQLAlchemy · [Swagger UI](http://localhost:18000/docs) |
| [Dữ liệu](db/) | PostgreSQL 17 · [Khởi tạo và cập nhật lược đồ](docs/setup-and-migrations.md) |
| [Chấm SQL](sandbox/) | Docker, PostgreSQL · [Cơ chế chấm và cách ly truy vấn](docs/grading-and-sandbox.md) |

Xem [hướng dẫn phát triển](docs/local-development.md) để cấu hình WSL2 trên Windows, kết nối dịch vụ AI, bật Free/Pro hoặc chạy kiểm thử. Thư gửi từ bản demo có thể xem tại [Mailpit](http://localhost:18025).

---

Đồ án Capstone · C1SE.70
