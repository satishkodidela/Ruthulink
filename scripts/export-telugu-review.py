#!/usr/bin/env python3
"""Export every EN/TE string pair for native-speaker Telugu review.

Reads packages/i18n/src/en.ts and te.ts (the source of truth) and writes:
  docs/telugu-review.md   grouped tables, readable on GitHub / a phone
  docs/telugu-review.csv  same rows for a spreadsheet (UTF-8 BOM for Excel)

Regenerate after any i18n change:
  python3 scripts/export-telugu-review.py

The reviewer fills in the "Reviewer correction" column (leave blank = OK).
Do not hand-edit the generated docs; corrections go back into te.ts, then
this script is re-run. Brand/grade names (RythuLink, DAP, NPK, MRP, UPI,
MeeSeva, Google) stay in Latin script by design.
"""
import csv
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EN_PATH = ROOT / "packages/i18n/src/en.ts"
TE_PATH = ROOT / "packages/i18n/src/te.ts"
MD_PATH = ROOT / "docs/telugu-review.md"
CSV_PATH = ROOT / "docs/telugu-review.csv"

# key: 'value' pairs; values are single-quoted TS strings, possibly escaped.
PAIR_RE = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)\s*:\s*'((?:[^'\\]|\\.)*)'")
PLACEHOLDER_RE = re.compile(r"\{[A-Za-z0-9_]+\}")


def decode_ts_string(raw: str) -> str:
    raw = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), raw)
    return (
        raw.replace("\\'", "'")
        .replace('\\"', '"')
        .replace("\\n", "\n")
        .replace("\\\\", "\\")
    )


def parse(path: Path) -> dict:
    pairs = PAIR_RE.findall(path.read_text(encoding="utf-8"))
    out = {}
    for key, raw in pairs:
        if key in out:
            raise SystemExit(f"duplicate key {key!r} in {path}")
        out[key] = decode_ts_string(raw)
    if not out:
        raise SystemExit(f"no strings parsed from {path} — format changed?")
    return out


# --- Grouping -------------------------------------------------------------
# Keys are flat camelCase, so screens are inferred from key names. Rules are
# tried in priority order (most specific first); display order is separate.
# A key matching nothing lands in "Other" — check that group after adding
# strings and extend the rules if it grows.
def _has(*fragments):
    return lambda k: any(f in k for f in fragments)


def _startswith(*prefixes):
    return lambda k: k.startswith(prefixes)


def _exact(*keys):
    s = set(keys)
    return lambda k: k in s


def _any(*rules):
    return lambda k: any(r(k) for r in rules)


GROUP_RULES = [
    ("Shop app — registration & claim", _any(
        _startswith("claim", "shopRegister", "shopLocation", "authorisation"),
        _exact("documentPhoto", "uploadPhoto", "cameraReason", "upiId",
               "openingHours", "submitForApproval", "waitingApproval",
               "waitingApprovalHint", "gpsPinTitle", "gpsPinReason",
               "useMyLocation", "locationPinned", "gpsOptional", "shopPhone",
               "loadingShops", "licenceExpired", "orPickMandal", "opensAt",
               "closesAt", "expiryInvalid", "upiInvalid", "shopDetails",
               "saveShopDetails", "checkApproval", "notApprovedYet", "shopName",
               "thisIsMyShop", "shopNotListed", "alreadyClaimed",
               "useShopLocation"),
    )),
    ("Shop app — orders, stock & sales", _any(
        _startswith("filter", "step", "err", "rejectReason", "shopDriverSearch",
                    "farmerPaid", "statNew", "statActive", "statSales",
                    "firstStock"),
        _exact("newOrders", "stockReminder", "updateStock", "stock",
               "pricePerBag", "priceAboveMrp", "markOutOfStock", "shopOpen",
               "shopClosed", "acceptOrder", "rejectOrder", "rejectReason",
               "confirmPayment", "uploadBill", "markReady", "enterPickupCode",
               "enterCode", "confirmHandover", "salesSummary", "todaySales",
               "soundAlertNote", "enableSoundAlert", "openForOrders",
               "closedForOrders", "shopHomeSub", "last7DaysSales",
               "minutesLeft", "timeUp", "newOrderAlertTitle",
               "newOrderAlertBody", "shopClosedBanner", "openShopNow",
               "licenceExpiredRenew", "licenceExpiresSoon", "alertsDenied",
               "needsAction", "needsActionNone", "allCaughtUp",
               "noOrdersInFilter", "orderAccepted", "orderRejected",
               "paymentConfirmed", "markedReady", "handedToDriver",
               "handedToFarmer", "waitingForPayment", "waitingForPaymentHint",
               "uploading", "problemReported", "callFarmer", "driverLabel",
               "callDriver", "retakeBill", "uploadFailed", "driverCodeHint",
               "farmerCodeHint", "enterDriverCode", "enterFarmerCode",
               "fixPriceFor", "stockSaveFailed", "saveChanges", "noChanges",
               "noProductsMatch", "unsaved", "enterPrice", "statTotalSales",
               "orderAlerts", "orderAlertsOffHint"),
    )),
    ("Delivery app", _any(
        _startswith("driverRegister", "vehicle", "trip", "statTrips",
                    "statEarned", "statOffers"),
        _exact("capacityKg", "licencePhoto", "online", "offline", "acceptTrip",
               "navigate", "atShop", "showCodeAtShop", "confirmBagCount",
               "handoverTitle", "enterFarmerOtp", "feeReceived",
               "markFeeReceived", "reportDamage", "farmerUnavailable",
               "earnings", "todayEarnings", "activeTrip", "newTripOffer", "noTrips",
               "deliveryHomeSub", "last7DaysEarnings"),
    )),
    ("Help, legal & support", _any(
        _startswith("privacy", "terms", "support", "delete"),
        _exact("help", "deleted", "updateRequired", "updateNow"),
    )),
    ("Login, account & guest browsing", _any(
        _startswith("phone", "otp", "guest", "login", "google", "password"),
        _exact("sendOtp", "verify", "mockOtpNote", "wrongOtp", "profileTitle",
               "yourName", "namePlaceholder", "nameRequired", "welcome",
               "greeting", "ordersGuestHint", "browseAsGuest",
               "continueWithGoogle", "orUseMobile", "createAccount",
               "alreadyHaveAccount", "newHere", "registerFailed", "logout",
               "profile"),
    )),
    ("Location & map", _any(
        _startswith("location", "useLocation", "gps", "map", "searchMandal",
                    "searchVillage", "inArea"),
        _exact("yourVillage", "pickVillage", "useCurrentLocation", "locating",
               "currentLocation", "orPickManually", "district", "mandal",
               "townVillage", "changeLocation", "approxKm", "listView",
               "mapView", "approxAreaPin", "youAreHere", "selectMandalFirst",
               "villagesCount", "shopsCount", "pickVillageInstead",
               "deliveringTo", "changeVillage", "village"),
    )),
    ("Cart, checkout & payment", _any(
        _startswith("cart", "deliveryFee", "address", "pay"),
        _exact("addToCart", "oneShopOnly", "quantity", "bags", "weightKg",
               "fulfilmentTitle", "pickup", "delivery", "driverBeforePay",
               "summary", "itemTotal", "totalToShop", "sendOrder",
               "shopUpiId", "iHavePaid", "payWithin", "deliverTo",
               "deliveryVillage", "addressRequired", "driverWillCall",
               "billDetails", "billPhoto", "viewBill", "addMore", "cartFrom",
               "totalWeight", "total", "items", "feePaidToDriver",
               "orderFailed", "paymentDeclaredNote", "reservedNote", "viewCart"),
    )),
    ("Orders, tracking, codes & ratings", _any(
        _startswith("state_", "order", "pickupCode", "deliveryOtp", "rate",
                    "report", "track"),
        _exact("disputeSent", "orders", "noOrders", "driverTimeoutOffer",
               "switchToPickup", "cancelOrder", "viewOrder", "orderAgain",
               "reorder", "ratingLabel", "history"),
    )),
    ("Home, search, shops & products", _any(
        _startswith("search", "cat", "promo", "viewAll", "buyAgain"),
        _exact("tagline", "shopsNearYou", "allShops", "comingSoon",
               "categories", "nearbyShops", "allProducts", "perBag",
               "inStock", "outOfStock", "lowStock", "updatedAt", "kmAway",
               "mrp", "licenceNo", "openNow", "closedNow", "hours",
               "callShop", "viewShop", "subsidisedPickupOnly",
               "ureaAvailabilityOnly", "stockDemoNote", "licencePending",
               "phoneNotListed", "farmerHomeSub", "shopByCategory",
               "bestPrice", "bestPrices", "add", "viewAll", "chooseShop",
               "selected", "comparePrices", "pickupOnlyShort",
               "availabilityShort", "saveVsMrp", "addedToCart", "stockLevel",
               "refreshHint", "priceAtShop", "mrpOnBag", "noStockYet",
               "productNotFound", "shopNotFound", "decreaseQty",
               "increaseQty", "clearSearch", "showMore", "searchShops",
               "noShops", "shopsOpenNow", "doorDelivery", "popularProducts",
               "mostBought", "youBoughtHere", "notYetOnRythuLink",
               "orderHere", "joiningSoon", "boughtFromShop", "productsCount"),
    )),
    ("App, language & common actions", _any(
        _startswith("app", "day"),
        _exact("chooseLanguage", "english", "telugu", "continue", "back",
               "cancel", "retry", "save", "loading", "offlineBanner",
               "queuedAction", "home", "settings", "language", "saved",
               "thankYou", "details", "call", "shop", "farmer", "driver",
               "status", "date", "requiredField", "invalidPhone",
               "addAddress", "demoMode", "errorGeneric", "networkError",
               "serverWaking", "todayLabel", "yesterdayLabel", "amLabel",
               "pmLabel", "justNow", "todayShort", "trips"),
    )),
]

DISPLAY_ORDER = [
    "App, language & common actions",
    "Login, account & guest browsing",
    "Location & map",
    "Home, search, shops & products",
    "Cart, checkout & payment",
    "Orders, tracking, codes & ratings",
    "Help, legal & support",
    "Shop app — registration & claim",
    "Shop app — orders, stock & sales",
    "Delivery app",
    "Other (new strings — please still review)",
]


def group_of(key: str) -> str:
    for name, rule in GROUP_RULES:
        if rule(key):
            return name
    return DISPLAY_ORDER[-1]


# --- High-risk flags ------------------------------------------------------
FLAG_RULES = [
    ("money", re.compile(
        r"₹|\b(price|prices|pay|paid|payment|mrp|fee|fees|total|amount|earn|"
        r"earnings|sales|refund|refunds|cash|upi|bill|money)\b", re.I),
     re.compile(r"Price|Pay|Paid|Mrp|Fee|Total|Amount|Earn|Sales|Bill|Upi|Cash")),
    ("code/OTP", re.compile(r"\b(otp|code|codes|password)\b", re.I),
     re.compile(r"Otp|Code|Password")),
    ("error", re.compile(
        r"\b(could not|cannot|can't|wrong|invalid|not found|too many|"
        r"no internet|expired|failed|unavailable|not enough|run out|"
        r"not given|denied|required)\b", re.I),
     re.compile(r"^err|Failed|Error|Wrong|Invalid|Denied|NotFound|Required")),
    ("legal/support", re.compile(
        r"\b(privacy|terms|support|grievance|licence|license|authorisation|"
        r"subsidised|urea|approval|delete your account|delete my account|"
        r"aadhaar|biometrics)\b", re.I),
     re.compile(r"Privacy|Terms|Support|Licence|Authorisation|Subsidised|"
                r"Urea|Approval|Delete")),
]


def flags_of(key: str, en: str, te: str) -> list:
    flags = [name for name, text_re, key_re in FLAG_RULES
             if text_re.search(en) or key_re.search(key)]
    if sorted(PLACEHOLDER_RE.findall(en)) != sorted(PLACEHOLDER_RE.findall(te)):
        flags.append("⚠ placeholder mismatch")
    if te == en:
        flags.append("same as English — check")
    return flags


def md_cell(s: str) -> str:
    return s.replace("|", "\\|").replace("\n", "<br>")


INSTRUCTIONS = """\
## Instructions for the reviewer

You are checking Telugu that was written by AI and has **not** been reviewed
by a native speaker yet. Please read each Telugu line as a farmer, shop owner
or delivery driver in Telangana would hear it — the words people actually use
at a fertiliser shop matter more than textbook Telugu.

1. **Start with the flagged rows** (⚠ money / code/OTP / error /
   legal/support). A wrong word there can cost someone money, lock them out
   with a code, or misstate their rights. Then do the rest group by group.
2. If a Telugu line is correct and natural, **leave "Reviewer correction"
   blank**. If it is wrong, awkward, too formal, or uses a word farmers
   would not say, write the full corrected Telugu line in that column.
3. **Keep placeholders exactly as they are**: `{phone}`, `{code}`, `{price}`,
   `{count}` etc. are replaced by real values in the app. Do not translate
   or remove them, and keep ₹ amounts and numbers as shown.
4. **Brand and grade names stay in Latin script**: RythuLink, DAP, NPK, MRP,
   UPI, MeeSeva, Google. Do not transliterate these into Telugu script.
5. Keep button/label text **short** — it must fit a phone button. Prefer the
   respectful form (మీరు) used elsewhere in the app.
6. If the English itself is unclear or you are unsure what a screen does,
   write a note in the correction column starting with `?` instead of
   guessing.
7. Easiest way to return corrections: edit the CSV
   (`docs/telugu-review.csv`) in a spreadsheet and send it back, or mark up
   this document. Corrections are then applied to
   `packages/i18n/src/te.ts` and this pack is regenerated.

> Generated by `scripts/export-telugu-review.py` from
> `packages/i18n/src/en.ts` + `te.ts`. Do not hand-edit; re-run the script.
"""


def main() -> int:
    en, te = parse(EN_PATH), parse(TE_PATH)
    problems = []
    if set(en) != set(te):
        problems.append(
            f"key mismatch: EN-only={sorted(set(en) - set(te))} "
            f"TE-only={sorted(set(te) - set(en))}")

    rows = []
    for key, en_text in en.items():  # source order within each group
        te_text = te.get(key, "")
        flags = flags_of(key, en_text, te_text)
        if any("placeholder mismatch" in f for f in flags):
            problems.append(f"placeholder mismatch: {key}")
        rows.append({
            "group": group_of(key), "key": key, "english": en_text,
            "telugu": te_text, "flags": "; ".join(flags),
        })

    flagged = [r for r in rows if r["flags"] and
               any(f in r["flags"] for f in
                   ("money", "code/OTP", "error", "legal/support",
                    "placeholder mismatch"))]

    # CSV (BOM so Excel shows Telugu correctly)
    with CSV_PATH.open("w", newline="", encoding="utf-8-sig") as fh:
        w = csv.writer(fh)
        w.writerow(["group", "key", "english", "telugu", "flags",
                    "reviewer_correction"])
        for name in DISPLAY_ORDER:
            for r in rows:
                if r["group"] == name:
                    w.writerow([r["group"], r["key"], r["english"],
                                r["telugu"], r["flags"], ""])

    # Markdown
    lines = [
        "# Telugu native-speaker review pack",
        "",
        f"**{len(rows)} strings** · **{len(flagged)} flagged high-risk** "
        "(money, codes/OTP, errors, legal/support — review these first).",
        "",
        INSTRUCTIONS,
        "## ⚠ Review these first (flagged)",
        "",
        "| Key | Group | Flags |",
        "|---|---|---|",
    ]
    for r in flagged:
        lines.append(f"| `{r['key']}` | {r['group']} | {md_cell(r['flags'])} |")
    for name in DISPLAY_ORDER:
        group_rows = [r for r in rows if r["group"] == name]
        if not group_rows:
            continue
        lines += ["", f"## {name} ({len(group_rows)})", "",
                  "| Key | English | Telugu (current) | Flags | Reviewer correction |",
                  "|---|---|---|---|---|"]
        for r in group_rows:
            lines.append(
                f"| `{r['key']}` | {md_cell(r['english'])} | "
                f"{md_cell(r['telugu'])} | {md_cell(r['flags'])} |  |")
    MD_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")

    by_group = {n: sum(1 for r in rows if r["group"] == n)
                for n in DISPLAY_ORDER}
    print(f"strings: {len(rows)}  flagged high-risk: {len(flagged)}")
    for name, count in by_group.items():
        if count:
            print(f"  {count:4d}  {name}")
    print(f"wrote {MD_PATH.relative_to(ROOT)} and {CSV_PATH.relative_to(ROOT)}")
    for p in problems:
        print(f"PROBLEM: {p}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
