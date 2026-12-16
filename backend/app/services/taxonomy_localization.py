"""Code-keyed Vietnamese localization for database taxonomy labels.

Preserves SQL and PostgreSQL keywords/identifiers (SELECT, JOIN, WHERE,
GROUP BY, HAVING, WAL, MVCC, EXPLAIN, ...) while presenting learner-facing
concept names, subject areas, and CLO titles in the active locale.
"""

from __future__ import annotations

from .question_localization import normalize_locale

SUBJECT_AREA_VI: dict[str, str] = {
    "Database Design": "Thiết kế cơ sở dữ liệu",
    "Performance": "Hiệu năng",
    "PostgreSQL Administration": "Quản trị PostgreSQL",
    "PostgreSQL Concurrency": "Đồng thời trong PostgreSQL",
    "PostgreSQL Data Definition": "Định nghĩa dữ liệu PostgreSQL",
    "PostgreSQL Data Manipulation": "Thao tác dữ liệu PostgreSQL",
    "PostgreSQL Data Types": "Kiểu dữ liệu PostgreSQL",
    "PostgreSQL Functions": "Hàm PostgreSQL",
    "PostgreSQL Performance": "Hiệu năng PostgreSQL",
    "PostgreSQL Querying": "Truy vấn PostgreSQL",
    "PostgreSQL Security": "Bảo mật PostgreSQL",
    "PostgreSQL Server Programming": "Lập trình phía máy chủ PostgreSQL",
    "Querying": "Truy vấn SQL",
    "SQL Foundations": "Nền tảng SQL",
    "SQL Querying": "Truy vấn SQL",
}

CLO_TITLE_VI: dict[str, str] = {
    "BENCH-DESIGN": "Mô hình hóa dữ liệu quan hệ và chuẩn hóa lược đồ",
    "BENCH-SQL": "Xây dựng và suy luận về truy vấn PostgreSQL",
    "BENCH-SQL-KNOW": "Giải thích cách sửa đổi dữ liệu và định nghĩa lược đồ SQL an toàn",
    "PGX-ADMIN": "Quản trị tính sẵn sàng của PostgreSQL",
    "PGX-CONCUR": "Phân tích xử lý đồng thời trong PostgreSQL",
    "PGX-DDL": "Thiết kế lược đồ và thao tác dữ liệu PostgreSQL",
    "PGX-FUNC": "Áp dụng các hàm và tìm kiếm toàn văn trong PostgreSQL",
    "PGX-PERF": "Tối ưu truy vấn và bảo trì PostgreSQL",
    "PGX-PROG": "Xây dựng chương trình phía máy chủ PostgreSQL",
    "PGX-QUERY": "Xây dựng và suy luận về truy vấn PostgreSQL nâng cao",
    "PGX-SEC": "Quản trị bảo mật PostgreSQL",
    "PGX-TYPES": "Áp dụng các kiểu dữ liệu và chuyển đổi kiểu trong PostgreSQL",
}

CONCEPT_NAME_VI: dict[str, str] = {
    "DB-1NF": "Dạng chuẩn 1 (1NF)",
    "DB-2NF": "Dạng chuẩn 2 (2NF)",
    "DB-3NF": "Dạng chuẩn 3 (3NF)",
    "DB-ER": "Mô hình hóa thực thể - liên kết (ER)",
    "DB-FD": "Phụ thuộc hàm",
    "DB-NORM": "Chuẩn hóa cơ sở dữ liệu",
    "IDX": "Đánh chỉ mục (Indexing)",
    "JOIN": "Phép nối JOIN",
    "PG-AGG-FUNC": "Hàm tổng hợp",
    "PG-ALTER": "Sửa đổi bảng (ALTER TABLE)",
    "PG-BACKUP": "Sao lưu và khôi phục",
    "PG-CASE": "Biểu thức điều kiện CASE",
    "PG-COLLATION": "Đối chiếu ký tự (Collation)",
    "PG-CONFIG": "Cấu hình máy chủ PostgreSQL",
    "PG-CONSTRAINT": "Ràng buộc toàn vẹn",
    "PG-CTE": "Biểu thức bảng chung (CTE)",
    "PG-DISTINCT": "DISTINCT và DISTINCT ON",
    "PG-DML": "INSERT/UPDATE/DELETE/RETURNING",
    "PG-DOMAIN": "Kiểu miền (Domain types)",
    "PG-EXPLAIN": "EXPLAIN và kế hoạch thực thi truy vấn",
    "PG-EXPR": "Biểu thức giá trị và toán tử",
    "PG-FTS": "Tìm kiếm toàn văn",
    "PG-FUNC-DATE": "Hàm ngày và giờ",
    "PG-FUNC-NUM": "Hàm số và toán học",
    "PG-FUNC-STR": "Hàm xử lý chuỗi",
    "PG-GENCOL": "Cột sinh tự động",
    "PG-IDENTITY": "Cột định danh (Identity columns)",
    "PG-INDEX": "Chỉ mục (Indexes)",
    "PG-INDEX-TYPES": "Các loại chỉ mục",
    "PG-ISOLATION": "Các mức cô lập giao dịch",
    "PG-JOIN-TYPES": "Các loại phép nối JOIN",
    "PG-KEYS": "Khóa chính và khóa ngoại",
    "PG-LIMIT": "LIMIT và OFFSET",
    "PG-LOCK": "Khóa tường minh (Explicit locking)",
    "PG-MATVIEW": "Khung nhìn vật chất hóa",
    "PG-MERGE": "MERGE",
    "PG-MONITOR": "Giám sát và thống kê hệ thống",
    "PG-MVCC": "Mô hình kiểm soát đồng thời MVCC",
    "PG-NULLS": "NULL và logic ba giá trị",
    "PG-ORDERBY": "ORDER BY",
    "PG-PARTITION": "Phân vùng bảng (Partitioning)",
    "PG-PATTERN": "Khớp mẫu chuỗi",
    "PG-PLPGSQL": "PL/pgSQL",
    "PG-PRIVILEGE": "Quyền truy cập (Privileges)",
    "PG-PROC": "Thủ tục lưu trữ (Procedures)",
    "PG-RECURSIVE": "Truy vấn đệ quy",
    "PG-REPLICATION": "Sao chép dữ liệu (Replication)",
    "PG-RLS": "Bảo mật cấp hàng (Row-level security)",
    "PG-ROLES": "Vai trò và thành viên (Roles)",
    "PG-SCHEMA": "Schema và search_path",
    "PG-SELECT-LIST": "Danh sách SELECT và bí danh cột",
    "PG-SETOPS": "Phép toán tập hợp (UNION/INTERSECT/EXCEPT)",
    "PG-STATS": "Thống kê trình lập kế hoạch (Planner statistics)",
    "PG-SYNTAX": "Cú pháp SQL và cấu trúc từ vựng",
    "PG-TABLE": "Định nghĩa bảng (CREATE TABLE)",
    "PG-TRIGGER": "Trình kích hoạt (Triggers)",
    "PG-TXN": "Giao dịch (Transactions)",
    "PG-TYPE-ARRAY": "Kiểu mảng (Array)",
    "PG-TYPE-BOOL": "Kiểu logic Boolean",
    "PG-TYPE-CHAR": "Kiểu ký tự",
    "PG-TYPE-DATE": "Kiểu ngày và giờ",
    "PG-TYPE-JSON": "Kiểu JSON",
    "PG-TYPE-MISC": "Kiểu Enum, UUID và các kiểu khác",
    "PG-TYPE-NUM": "Kiểu dữ liệu số",
    "PG-TYPE-RANGE": "Kiểu khoảng giá trị (Range và multirange)",
    "PG-TYPECONV": "Chuyển đổi kiểu dữ liệu",
    "PG-UDF": "Hàm do người dùng định nghĩa",
    "PG-VACUUM": "VACUUM và ANALYZE",
    "PG-VIEW": "Khung nhìn (Views)",
    "PG-WAL": "Nhật ký WAL (Write-Ahead Log)",
    "PG-WINDOW": "Hàm cửa sổ (Window functions)",
    "SELECT": "Cơ bản về SELECT",
    "SQL-DDL-KNOW": "Kiến thức DDL",
    "SQL-DML-KNOW": "Kiến thức DML",
    "SQL-GROUP": "GROUP BY",
    "SQL-HAVING": "HAVING",
    "SQL-JOIN": "JOIN",
    "SQL-SELECT": "SELECT",
    "SQL-SUBQUERY": "Truy vấn con (Subquery)",
    "SQL-WHERE": "WHERE",
}


def localize_concept_name(
    concept_code: str | None,
    fallback_name: str,
    locale: str | None = "vi",
) -> str:
    if normalize_locale(locale) != "vi":
        return fallback_name
    if concept_code and concept_code in CONCEPT_NAME_VI:
        return CONCEPT_NAME_VI[concept_code]
    return fallback_name


def localize_subject_area(
    subject_area: str | None,
    locale: str | None = "vi",
) -> str:
    if not subject_area:
        return "Chưa phân loại" if normalize_locale(locale) == "vi" else "Uncategorized"
    if normalize_locale(locale) != "vi":
        return subject_area
    return SUBJECT_AREA_VI.get(subject_area, subject_area)


def localize_clo_title(
    clo_code: str | None,
    fallback_title: str,
    locale: str | None = "vi",
) -> str:
    if normalize_locale(locale) != "vi":
        return fallback_title
    if clo_code and clo_code in CLO_TITLE_VI:
        return CLO_TITLE_VI[clo_code]
    return fallback_title


_GENERIC_SESSION_TITLES = {
    "Luyện tập tự chọn",
    "Custom practice",
    "Bài kiểm tra tự chọn",
    "Custom test",
    "Luyện tập AI thích ứng",
    "Bài thích ứng tự chọn",
    "Custom adaptive session",
}

_SESSION_TITLE_BY_KIND = {
    "vi": {
        "practice": "Luyện tập tự chọn",
        "test": "Bài kiểm tra tự chọn",
        "adaptive": "Bài thích ứng tự chọn",
    },
    "en": {
        "practice": "Custom practice",
        "test": "Custom test",
        "adaptive": "Custom adaptive session",
    },
}


def localize_session_title(
    raw_title: str | None,
    locale: str | None = "vi",
    *,
    session=None,
) -> str:
    """Localize generic learner-defined session titles while preserving custom ones."""
    title = str(raw_title or "")
    trimmed = title.strip()
    if trimmed not in _GENERIC_SESSION_TITLES:
        return title
    snapshot = getattr(session, "config_snapshot", None) or {}
    runner_mode = snapshot.get("runner_mode")
    result_kind = snapshot.get("result_kind")
    assembly_mode = snapshot.get("assembly_mode")
    purpose = getattr(session, "purpose", None)
    if (
        runner_mode in ("adaptive", "ai_adaptive")
        or result_kind == "estimated_ability"
        or assembly_mode == "ADAPTIVE"
        or trimmed in ("Luyện tập AI thích ứng", "Bài thích ứng tự chọn", "Custom adaptive session")
    ):
        kind = "adaptive"
    elif purpose == "TEST" or runner_mode == "fixed" or trimmed in ("Bài kiểm tra tự chọn", "Custom test"):
        kind = "test"
    else:
        kind = "practice"
    active = normalize_locale(locale)
    return _SESSION_TITLE_BY_KIND["vi" if active == "vi" else "en"][kind]
