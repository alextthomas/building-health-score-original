"""Generate realistic (fictional) HOA document packages as PDFs.

Run:  uv run python -m data_gen.packages
Writes data/packages/<building-id>/{01_budget.pdf, 02_reserve_study.pdf, 03/04 minutes,
05_insurance.pdf, 06_engineering.pdf, building.json}
"""
from __future__ import annotations

import json

from reportlab.lib import colors
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from config import PACKAGES_DIR
from data_gen.buildings import BUILDINGS

SS = getSampleStyleSheet()
H1 = ParagraphStyle("h1", parent=SS["Heading1"], fontSize=16, spaceAfter=6)
H2 = ParagraphStyle("h2", parent=SS["Heading2"], fontSize=12.5, spaceBefore=10, spaceAfter=4)
P = ParagraphStyle("p", parent=SS["BodyText"], fontSize=10, leading=14)
SMALL = ParagraphStyle("s", parent=P, fontSize=8.5, textColor=colors.grey)
FICTION = "FICTIONAL DOCUMENT generated for a proof-of-concept demonstration. Not a real association."


def money(x: float) -> str:
    return f"${x:,.0f}"


def table(rows, widths=None, header=True):
    t = Table(rows, colWidths=widths, hAlign="LEFT")
    style = [
        ("FONT", (0, 0), (-1, -1), "Helvetica", 9),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#b8c2cc")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
    ]
    if header:
        style += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e8eef4")), ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 9)]
    t.setStyle(TableStyle(style))
    return t


def build(path, story):
    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.grey)
        canvas.drawString(0.75 * inch, 0.5 * inch, FICTION)
        canvas.drawRightString(7.75 * inch, 0.5 * inch, f"Page {doc.page}")
        canvas.restoreState()

    SimpleDocTemplate(str(path), pagesize=LETTER, leftMargin=0.75 * inch, rightMargin=0.75 * inch,
                      topMargin=0.7 * inch, bottomMargin=0.8 * inch).build(story, onFirstPage=footer, onLaterPages=footer)


def boiler(b):
    return Paragraph(
        f"{b['name']} is a {b['stories']}-story residential condominium containing {b['units']} units, "
        f"constructed in {b['year_built']} and located at {b['address']}.", P)


def budget_pdf(b, path):
    inc = b["assessment_income"]; rc = b["reserve_contribution"]
    op = inc - rc
    lines = [("Management fees", .07), ("Insurance", .32), ("Utilities", .14), ("Repairs & maintenance", .12),
             ("Payroll & staffing", .18), ("Landscaping", .04), ("Legal & professional", .05), ("Administrative", .03), ("Contingency", .05)]
    s = [Paragraph(f"{b['name']}", H1), Paragraph(f"Adopted Annual Operating Budget - Fiscal Year {b['fiscal_year']}", H2), boiler(b), Spacer(1, 8),
         Paragraph("Income", H2),
         table([["Line item", "Annual amount"], ["Regular owner assessments", money(inc)], ["Late fees & other income", money(inc * .004)]], [4.2 * inch, 1.8 * inch]),
         Paragraph("Operating expenses", H2),
         table([["Line item", "Annual amount"]] + [[n, money(op * f)] for n, f in lines] + [["Total operating expenses", money(op)]], [4.2 * inch, 1.8 * inch]),
         Paragraph("Reserve contribution", H2),
         table([["Line item", "Annual amount"], ["Transfer to replacement reserve fund", money(rc)]], [4.2 * inch, 1.8 * inch]),
         Spacer(1, 6),
         Paragraph(f"The annual contribution to the replacement reserve fund is {money(rc)}, which represents "
                   f"{rc / inc:.1%} of total annual assessment income of {money(inc)}.", P),
         Paragraph(f"The most recent reserve study recommends an annual reserve contribution of {money(b['recommended_contribution'])}.", P),
         Paragraph("Special assessment history", H2), Paragraph(b["prior_sa"], P),
         Spacer(1, 10), Paragraph("Adopted by the Board of Directors. Assessments are payable monthly.", SMALL)]
    build(path, s)


def reserve_pdf(b, path):
    pf = b["reserve_balance"] / b["fully_funded_balance"]
    rows = [["Component", "Remaining life (yrs)", "Replacement cost"]] + [[c, str(r), money(cost)] for c, r, cost in b["components"]]
    s = [Paragraph("Reserve Study - Full Update with Site Visit", H1),
         Paragraph(f"Prepared for {b['name']}", H2),
         Paragraph(f"Prepared by: {b['study_firm']}, an independent reserve specialist firm. Report date: {b['study_date']}.", P),
         boiler(b), Paragraph("Executive summary", H2),
         Paragraph(f"As of the study date, the reserve fund balance is {money(b['reserve_balance'])} and the fully funded balance is "
                   f"{money(b['fully_funded_balance'])}, resulting in a percent funded of {pf:.0%}.", P),
         Paragraph(f"We recommend an annual reserve contribution of {money(b['recommended_contribution'])} to reach and maintain an adequate funding level.", P),
         Paragraph("A percent funded below 30% is generally considered weak, 30% to 70% fair, and above 70% strong.", SMALL),
         PageBreak(), Paragraph("Component inventory", H2), table(rows, [3.6 * inch, 1.4 * inch, 1.5 * inch]),
         Paragraph("Thirty-year funding plan", H2),
         Paragraph("Projections assume 3.0% annual inflation and 1.5% interest earned on reserve balances. "
                   "Projected expenditures in the next five years are driven by the components listed with the shortest remaining life.", P)]
    build(path, s)


def minutes_pdf(b, date, items, path):
    s = [Paragraph(f"{b['name']}", H1), Paragraph(f"Minutes of the Regular Meeting of the Board of Directors - {date}", H2),
         Paragraph("A quorum of the Board was present. The meeting was called to order at 6:30 PM. Minutes of the prior meeting were approved.", P),
         Paragraph("Business discussed", H2)]
    for i, t in enumerate(items, 1):
        s.append(Paragraph(f"{i}. {t}", P))
    s += [Paragraph("Owner comments", H2), Paragraph("Several owners addressed the board regarding the items above.", P),
          Paragraph("There being no further business, the meeting was adjourned.", P)]
    build(path, s)


def insurance_pdf(b, path):
    ins = b["insurance"]
    chg = ins["premium"] / ins["prior_premium"] - 1
    s = [Paragraph("Commercial Property - Master Policy Declarations", H1),
         Paragraph(f"Named insured: {b['name']}", H2),
         table([["Item", "Detail"], ["Carrier", ins["carrier"]], ["Policy period", "07/01/2026 - 07/01/2027"],
                ["Annual premium", money(ins["premium"])], ["Expiring premium", money(ins["prior_premium"])],
                ["Limit of insurance", ins["limit"]], ["Deductibles", Paragraph(ins["deductible"], P)]], [1.8 * inch, 4.7 * inch]),
         Paragraph("Underwriting notes", H2),
         Paragraph(f"The annual premium changed by {chg:+.0%} versus the expiring policy.", P)]
    s += [Paragraph(n, P) for n in ins["notes"]]
    build(path, s)


def engineering_pdf(b, path):
    st = b["structural"]
    s = [Paragraph(st["title"], H1), Paragraph(f"{b['name']}", H2),
         Paragraph(f"Prepared by {st['firm']}. Report date: {st['date']}.", P), boiler(b), Paragraph("Findings", H2)]
    s += [Paragraph(f"- {f}", P) for f in st["findings"]]
    if b.get("litigation"):
        s += [Paragraph("Legal status", H2), Paragraph(f"The findings are the subject of pending litigation: {b['litigation']}", P)]
    build(path, s)


def main():
    for b in BUILDINGS:
        d = PACKAGES_DIR / b["id"]
        d.mkdir(parents=True, exist_ok=True)
        budget_pdf(b, d / "01_budget.pdf")
        reserve_pdf(b, d / "02_reserve_study.pdf")
        for i, (date, items) in enumerate(b["minutes"]):
            minutes_pdf(b, date, items, d / f"0{3 + i}_board_minutes.pdf")
        insurance_pdf(b, d / "05_insurance_declarations.pdf")
        engineering_pdf(b, d / "06_engineering_report.pdf")
        meta = {k: b[k] for k in ("id", "short", "name", "address", "state", "coastal", "climate")}
        meta["climate_source"] = "Illustrative climate exposure (PoC). Production: FEMA NFHL, NOAA, USFS wildfire hazard, First Street-style models."
        (d / "building.json").write_text(json.dumps(meta, indent=2))
        print(f"wrote package -> {d}")


if __name__ == "__main__":
    main()
