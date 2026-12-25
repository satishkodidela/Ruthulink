"""Fee first, bags at the door (Sathish, 24 and 25 Dec 2026).

On a delivery order with this plan the farmer pays twice, straight to the
person who earned it; RUTHU never holds money:

  awaiting_payment   the delivery fee, to the driver, before the driver starts
  out_for_delivery   the bags, to the shop, after checking them at the door

Three rules:
  1. The driver keeps the fee if the farmer refuses a bag or is not home.
  2. If the shop sent a bad bag, the shop pays the fee back to the farmer.
  3. The farmer gets the delivery code only once the shop has the bag money.

payment_declared, payment_method and payment_refused_at always describe the
payment being asked for now, so timeouts and races work as they do for any
order. They are cleared when the fee has come; bags_paid_at then says whether
the shop has its money.
"""
PLAN = "fee_first"

# Why a farmer sends the bags back, and whether it is the shop's fault.
REFUSE_REASONS = {"damaged": True, "wrong_item": True, "expired": True, "changed_mind": False}


def fee_first(o): return o.pay_plan == PLAN


def paying_fee(o):
    """The money being asked for now is the driver's fee."""
    return fee_first(o) and o.state in ("awaiting_payment", "expired") and not o.fee_received


def paying_bags(o):
    return fee_first(o) and o.state == "out_for_delivery" and o.bags_paid_at is None


def amount_due(o):
    return (o.delivery_fee_paise if paying_fee(o) else o.item_total_paise) or 0


def refund_amount(o):
    """What the shop gives back. The delivery fee is between farmer and
    driver, except here, where the shop makes good a fee it wasted."""
    if not fee_first(o): return o.item_total_paise or 0
    return ((o.item_total_paise or 0) if o.bags_paid_at else 0) + ((o.delivery_fee_paise or 0) if o.fee_refund else 0)


def clear_payment(o):
    """Ready to ask for the next payment."""
    o.payment_declared = False; o.payment_method = None
    o.payment_refused_at = None; o.payment_deadline = None


def code_visible(o):
    """Rule 3: no code, no handover, until the shop has the bag money."""
    return not fee_first(o) or o.bags_paid_at is not None
