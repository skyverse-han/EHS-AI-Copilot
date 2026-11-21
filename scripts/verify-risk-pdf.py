"""Verify and render the two synthetic PDFs produced by the Electron E2E."""

import json
from pathlib import Path
import sys

import fitz


def compact(text: str) -> str:
    return "".join(text.split())


def check_page_dimensions(doc: fitz.Document) -> None:
    for page in doc:
        assert abs(page.rect.width - 595.3) < 2, page.rect
        assert abs(page.rect.height - 841.9) < 2, page.rect
        assert not page.get_links(), f"Unexpected links on page {page.number + 1}"


def render(page: fitz.Page, filename: Path) -> None:
    page.get_pixmap(dpi=120, alpha=False).save(filename)


def verify_reports(output: Path, escaped_fixture: str) -> None:
    with fitz.open(output / "risk-company-a.pdf") as report:
        assert report.page_count >= 4, report.page_count
        check_page_dimensions(report)
        texts = [compact(page.get_text()) for page in report]
        assert all(texts), "Unexpected blank page"
        full_text = "".join(texts)
        for marker in (
            "风险分级管控与隐患排查报告",
            "合成验收甲企业",
            "作业活动3",
            "风险2",
            "管控措施14",
            "排查项18",
            "重大风险1",
            "低风险1",
            "LECL0E2C20D0",
            "历史文本依据&标识",
            "数组依据甲",
            "数组依据乙",
            "合成高压部件",
            "合成巡检岗位",
            "合成排查岗位",
            compact(escaped_fixture),
        ):
            assert marker in full_text, f"Missing PDF text: {marker}"
        assert "末页完整性标记" in texts[-1], "Final inspection did not survive pagination"
        render(report[0], output / "risk-company-a-first.png")
        render(report[report.page_count // 2], output / "risk-company-a-middle.png")
        render(report[-1], output / "risk-company-a-last.png")
        a_pages = report.page_count
    with fitz.open(output / "risk-company-b-empty.pdf") as report:
        assert report.page_count == 1, report.page_count
        check_page_dimensions(report)
        text = compact(report[0].get_text())
        for marker in (
            "合成验收乙企业", "作业活动0", "风险0", "管控措施0", "排查项0",
            "暂无风险记录", "暂无管控措施", "暂无隐患排查项",
        ):
            assert marker in text, f"Missing empty PDF text: {marker}"
        for marker in ("合成验收甲企业", "合成热源", "末页完整性标记", "合成巡检岗位"):
            assert marker not in text, f"Cross-company PDF text: {marker}"
        render(report[0], output / "risk-company-b-empty.png")
    result = {"companyAPages": a_pages, "companyBPages": 1, "pageSize": "A4", "renderer": f"PyMuPDF {fitz.__version__}"}
    (output / "pdf-inspection.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result))


if __name__ == "__main__":
    verify_reports(Path(sys.argv[1]), sys.argv[2])
