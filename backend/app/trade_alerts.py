"""What a shop owner or a driver reads on the phone when an order moves.

They used to get the internal state name ("Order awaiting_payment"), also
for their own taps. Same rules as farmer_alerts: one table, plain English and
Telugu, and no codes, phone numbers or addresses, because an alert can show
on a locked phone.
"""
from .farmer_alerts import LANGS, clock, rupees

TEXT = {
    # ---- shop ----
    "shop_new_pickup": {
        "en": ("New order", "₹{amount}. The farmer will collect it. Accept by {time}."),
        "te": ("కొత్త ఆర్డర్", "₹{amount}. రైతు వచ్చి తీసుకుంటారు. {time} లోపు అంగీకరించండి.")},
    "shop_new_delivery": {
        "en": ("New order", "₹{amount}. A driver will collect it. Accept by {time}."),
        "te": ("కొత్త ఆర్డర్", "₹{amount}. డ్రైవర్ వచ్చి తీసుకెళ్తారు. {time} లోపు అంగీకరించండి.")},
    "shop_paid_upi": {
        "en": ("The farmer says they have paid", "₹{amount} by UPI. Check your UPI app, then open the order."),
        "te": ("చెల్లించినట్లు రైతు చెబుతున్నారు", "UPI ద్వారా ₹{amount}. మీ UPI యాప్ చూసి, తర్వాత ఆర్డర్ తెరవండి.")},
    "shop_pays_cash": {
        "en": ("The farmer will pay cash", "Take ₹{amount} at the shop, then confirm it in the order."),
        "te": ("రైతు నగదు చెల్లిస్తారు", "దుకాణంలో ₹{amount} తీసుకుని, తర్వాత ఆర్డర్‌లో ఖాయం చేయండి.")},
    "shop_driver_found": {
        "en": ("Driver found", "The farmer can now pay you ₹{amount}. Keep the bags until the money comes."),
        "te": ("డ్రైవర్ దొరికారు", "రైతు ఇప్పుడు మీకు ₹{amount} చెల్లించవచ్చు. డబ్బు వచ్చే వరకు బస్తాలు ఉంచండి.")},
    "shop_new_driver": {
        "en": ("New driver found", "A new driver will come for this order."),
        "te": ("కొత్త డ్రైవర్ దొరికారు", "ఈ ఆర్డర్ కోసం కొత్త డ్రైవర్ వస్తారు.")},
    "shop_driver_left": {
        "en": ("The driver cannot come", "We are looking for another driver. Keep the bags at the shop."),
        "te": ("డ్రైవర్ రాలేకపోతున్నారు", "మరో డ్రైవర్ కోసం వెతుకుతున్నాం. బస్తాలు దుకాణంలోనే ఉంచండి.")},
    "shop_now_pickup": {
        "en": ("The farmer will collect the order", "No driver is coming for it now."),
        "te": ("రైతే వచ్చి ఆర్డర్ తీసుకుంటారు", "దీని కోసం ఇప్పుడు డ్రైవర్ రారు.")},
    "shop_cancelled": {
        "en": ("Order cancelled", "₹{amount}. Do not pack or hand over this order."),
        "te": ("ఆర్డర్ రద్దయింది", "₹{amount}. ఈ ఆర్డర్ ప్యాక్ చేయకండి, ఎవరికీ ఇవ్వకండి.")},
    "shop_cancelled_refund": {
        "en": ("Order stopped. Give the money back", "Give the farmer ₹{amount} back, then open the order to say so."),
        "te": ("ఆర్డర్ ఆగింది. డబ్బు తిరిగి ఇవ్వండి", "రైతుకు ₹{amount} తిరిగి ఇచ్చి, ఆర్డర్ తెరిచి ఆ విషయం తెలపండి.")},
    "shop_delivered": {
        "en": ("Order delivered", "The farmer has the order worth ₹{amount}."),
        "te": ("ఆర్డర్ చేరింది", "₹{amount} విలువైన ఆర్డర్ రైతుకు చేరింది.")},
    "shop_problem": {
        "en": ("The farmer reported a problem", "This order is on hold. Open it to see what they said."),
        "te": ("రైతు సమస్య తెలిపారు", "ఈ ఆర్డర్ ఆపి ఉంచాం. రైతు ఏం చెప్పారో చూడటానికి తెరవండి.")},
    "shop_problem_answered": {
        "en": ("The problem was looked at", "Open the order to see what happens next."),
        "te": ("సమస్యను పరిశీలించాం", "తర్వాత ఏమిటో చూడటానికి ఆర్డర్ తెరవండి.")},
    "shop_bags_back": {
        "en": ("The bags are coming back", "The driver could not hand them over. Count them when they arrive."),
        "te": ("బస్తాలు తిరిగి వస్తున్నాయి", "డ్రైవర్ వాటిని ఇవ్వలేకపోయారు. వచ్చాక లెక్కపెట్టండి.")},
    "shop_approved": {
        "en": ("Your shop is approved", "Add your stock and prices, and farmers can order from you."),
        "te": ("మీ దుకాణం ఆమోదం పొందింది", "మీ స్టాక్, ధరలు చేర్చండి. రైతులు మీ దగ్గర ఆర్డర్ చేయవచ్చు.")},
    "shop_suspended": {
        "en": ("Your shop is paused", "Farmers cannot order from you now. Open the app to see more."),
        "te": ("మీ దుకాణం ఆపివేయబడింది", "రైతులు ఇప్పుడు మీ దగ్గర ఆర్డర్ చేయలేరు. వివరాలకు యాప్ తెరవండి.")},
    # ---- driver ----
    "driver_paid": {
        "en": ("The farmer has paid", "Go to {shop} for the bags. Open the trip for the way."),
        "te": ("రైతు చెల్లించారు", "బస్తాల కోసం {shop} దగ్గరకు వెళ్లండి. దారి కోసం ట్రిప్ తెరవండి.")},
    "driver_ready": {
        "en": ("The bags are ready", "Collect them from {shop}."),
        "te": ("బస్తాలు సిద్ధంగా ఉన్నాయి", "{shop} దగ్గర తీసుకోండి.")},
    "driver_cancelled": {
        "en": ("Trip cancelled", "Do not go to {shop}. This order was cancelled."),
        "te": ("ట్రిప్ రద్దయింది", "{shop} దగ్గరకు వెళ్లకండి. ఈ ఆర్డర్ రద్దయింది.")},
    "driver_problem": {
        "en": ("This trip is on hold", "The farmer reported a problem. Open the trip before you go on."),
        "te": ("ఈ ట్రిప్ ఆపి ఉంచాం", "రైతు సమస్య తెలిపారు. ముందుకు వెళ్లే ముందు ట్రిప్ తెరవండి.")},
    "driver_problem_answered": {
        "en": ("Your trip can go on", "The problem was looked at. Open the trip for the next step."),
        "te": ("మీ ట్రిప్ కొనసాగించవచ్చు", "సమస్యను పరిశీలించాం. తర్వాతి దశ కోసం ట్రిప్ తెరవండి.")},
    "driver_take_back": {
        "en": ("Take the bags back", "Take them to {shop}. Do not give them to the farmer."),
        "te": ("బస్తాలు తిరిగి తీసుకెళ్లండి", "వాటిని {shop} దగ్గరకు తీసుకెళ్లండి. రైతుకు ఇవ్వకండి.")},
    "driver_returned": {
        "en": ("The shop has the bags back", "This trip is finished."),
        "te": ("బస్తాలు దుకాణానికి చేరాయి", "ఈ ట్రిప్ పూర్తయింది.")},
    "driver_approved": {
        "en": ("You are approved", "Go online in the app to get trips."),
        "te": ("మీకు ఆమోదం లభించింది", "ట్రిప్‌ల కోసం యాప్‌లో ఆన్‌లైన్‌కు రండి.")},
    "driver_suspended": {
        "en": ("Your trips are paused", "You will not get new trips now. Open the app to see more."),
        "te": ("మీ ట్రిప్‌లు ఆపివేయబడ్డాయి", "ఇప్పుడు కొత్త ట్రిప్‌లు రావు. వివరాలకు యాప్ తెరవండి.")},
}


def render(key, lang, params):
    title, body = TEXT[key][lang if lang in LANGS else "en"]
    return title, body.format(**{"shop": "", "amount": "", "time": "", **(params or {})})


def _instruction(user_id, key, params=None, order_id=None):
    """English is stored as a fallback; the language is looked up when it is sent."""
    title, body = render(key, "en", params)
    return {"user_id": user_id, "title": title, "body": body, "order_id": order_id,
            "msg": key, "params": params or {}}


def trade_note(user_id, key, order, shop=None):
    """One notification instruction for this order's shop owner or driver."""
    name = " ".join((shop.name if shop else "").split())[:40] or "the shop"
    return _instruction(user_id, key, {
        "shop": name, "amount": rupees(order.item_total_paise), "time": clock(order.shop_deadline)}, order.id)


def status_note(user_id, who, status):
    """A shop ("shop") or driver ("driver") was approved or suspended."""
    return _instruction(user_id, f"{who}_{status}")


def shop_alert(order, old, state, event_type=None, by_farmer=False):
    """The alert for a change somebody else made, or None when the shop has
    nothing to do or learn from it."""
    if state == "cancelled": return "shop_cancelled_refund" if order.refund_status == "due" else "shop_cancelled"
    if state == "returning": return "shop_bags_back"
    if state == "disputed": return "shop_problem"  # old already reads "disputed" here
    if old == "disputed": return "shop_problem_answered"
    if event_type == "order.driver_accepted.v1":
        return "shop_driver_found" if state == "awaiting_payment" else "shop_new_driver"
    # The only step a farmer takes into these states is "I will collect it".
    if by_farmer and state in ("awaiting_payment", "paid", "ready"): return "shop_now_pickup"
    if state == "awaiting_driver": return "shop_driver_left"
    return "shop_delivered" if state == "delivered" else None


def driver_alert(order, old, state):
    """The same for the driver on the trip."""
    if state == "returning": return "driver_take_back"
    if state == "cancelled": return "driver_cancelled"
    if state == "disputed": return "driver_problem"
    if state == "delivered": return None  # the driver did that; a later complaint is not theirs to act on
    if old == "disputed" and state != "returned": return "driver_problem_answered"
    return {"paid": "driver_paid", "ready": "driver_ready", "returned": "driver_returned"}.get(state)
