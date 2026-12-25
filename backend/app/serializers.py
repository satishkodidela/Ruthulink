from datetime import timedelta as _timedelta
from .config import settings as _settings
from .services import haversine_km, aware as _aware
from .security import sign_day_link as _sign_day_link

from .door_payment import code_visible, paying_fee, refund_amount
def iso(dt): return dt.isoformat() if dt else None

def return_after(o):
    """When the driver may start taking the bags back after reporting the
    farmer not available: report time + RETURN_WAIT_MINUTES (the same rule
    /return-start enforces), so the app's countdown follows the server."""
    if o.report_kind != "farmer_unavailable" or not o.report_at: return None
    return _aware(o.report_at) + _timedelta(minutes=_settings.return_wait_minutes)

def user_out(u):
    # google_linked / has_password let apps offer Link / Unlink Google (#264);
    # never the sub or the hash themselves.
    linked, has_pw = bool(getattr(u, "google_sub", None)), bool(getattr(u, "password_hash", None))
    return {"id": u.id, "phone": u.phone, "email": u.email, "role": u.role, "name": u.name, "village_id": u.village_id, "villageId": u.village_id,
            "google_linked": linked, "googleLinked": linked, "has_password": has_pw, "hasPassword": has_pw,
            # Delivery contact mobile for Google-only farmers (#269); not a login.
            "contact_phone": u.contact_phone, "contactPhone": u.contact_phone}

def village_out(v):
    return {"id": v.id, "name": v.name, "name_te": v.name_te, "nameTe": v.name_te, "mandal": v.mandal, "lat": v.lat, "lng": v.lng}

def product_out(p, best=None):
    # best (#750): cheapest in-stock offer from an orderable shop, computed
    # by the /products list route; None = no such offer (never invented).
    # Other callers pass nothing, so the fields stay null there.
    price = best["price_paise"] if best else None
    shop_id = best["shop_id"] if best else None
    shop_name = best["shop_name"] if best else None
    stock_qty = best["stock_qty"] if best else None
    return {"id": p.id, "name": p.name, "name_te": p.name_te, "nameTe": p.name_te,
            "brand": getattr(p, "brand", "") or "", "manufacturer": getattr(p, "manufacturer", "") or "",
            "grade": getattr(p, "grade", "") or "", "category": p.category,
            "unit": p.unit, "weight_kg": p.weight_kg, "weightKg": p.weight_kg, "mrp_paise": p.mrp_paise,
            "mrpPaise": p.mrp_paise, "subsidised": p.subsidised, "availability_only": p.availability_only,
            "availabilityOnly": p.availability_only, "description": p.description,
            "best_price_paise": price, "bestPricePaise": price,
            "best_price_shop_id": shop_id, "bestPriceShopId": shop_id,
            "best_price_shop_name": shop_name, "bestPriceShopName": shop_name,
            "best_price_stock_qty": stock_qty, "bestPriceStockQty": stock_qty}

def shop_out(s, distance_km=None):
    d = {"id": s.id, "name": s.name, "village_id": s.village_id, "villageId": s.village_id,
         "authorisation_no": s.authorisation_no, "authorisationNo": s.authorisation_no,
         "authorisation_expiry": s.authorisation_expiry.isoformat() if s.authorisation_expiry else None,
         "authorisationExpiry": s.authorisation_expiry.isoformat() if s.authorisation_expiry else None,
         "upi_id": s.upi_id, "upiId": s.upi_id, "phone": s.phone, "opening_hours": s.opening_hours,
         "openingHours": s.opening_hours, "is_open": s.is_open, "isOpen": s.is_open,
         "status": s.status, "approved": s.status == "approved", "lat": s.lat, "lng": s.lng,
         "rating": s.rating, "document_url": s.document_url, "mandal": s.mandal,
         "address": s.address, "location_precision": s.location_precision,
         "locationPrecision": s.location_precision, "claimed": s.claimed,
         "subscription_status": s.subscription_status, "subscription_plan": s.subscription_plan}
    if distance_km is not None: d["distance_km"] = distance_km; d["distanceKm"] = distance_km
    return d

def company_unknown(product, bag):
    """The company rule (#814): with the setting on, a product the catalogue
    has no maker for waits until the shop has shown which company its bag is."""
    return bool(_settings.require_bag_company and product and not product.availability_only
                and not (product.manufacturer or "").strip() and not bag)

def stock_out(st, bag=None, product=None):
    """bag: the live BagPhoto for this shop and product, or None (#798)."""
    return {"id": st.id, "shop_id": st.shop_id, "shopId": st.shop_id, "product_id": st.product_id,
            "productId": st.product_id, "qty": st.qty, "price_paise": st.price_paise, "pricePaise": st.price_paise,
            "out_of_stock": st.out_of_stock, "outOfStock": st.out_of_stock, "updated_at": iso(st.updated_at),
            "stock_updated_at": iso(st.updated_at), "updatedAt": iso(st.updated_at),
            "bagPhoto": bag_photo_out(bag) if bag else None, "companyUnknown": company_unknown(product, bag)}

def bag_photo_out(b, signed=False):
    """Every word here is the shop's own, typed from the bag. Plain links open
    only while the photo is live; signed ones are for people it was shown to
    or who own it, and open whatever its state (#810)."""
    base = f"/api/v1/bag-photos/{b.id}"
    key = f"?token={_sign_day_link(b.id, 'bag')}" if signed else ""
    return {"id": b.id, "shopId": b.shop_id, "productId": b.product_id, "company": b.company,
            "batchNo": b.batch_no, "printedPricePaise": b.printed_price_paise,
            "takenAt": iso(b.created_at), "thumbUrl": f"{base}/thumb{key}", "frontUrl": f"{base}/front{key}",
            "labelUrl": f"{base}/label{key}" if b.label_upload_id else None}

# Trip states in which the assigned driver shares a live position (#39).
LIVE_LOCATION_STATES = ("paid", "ready", "out_for_delivery", "returning")

def driver_location(o):
    """Latest driver point while the trip is active, else None."""
    if o.state not in LIVE_LOCATION_STATES or o.driver_lat is None or o.driver_lng is None: return None
    return {"lat": o.driver_lat, "lng": o.driver_lng, "at": iso(o.driver_location_at)}

def handover_location(o):
    if o.handover_lat is None or o.handover_lng is None: return None
    return {"lat": o.handover_lat, "lng": o.handover_lng}

def driver_out(d):
    return {"id": d.id, "name": d.name, "phone": d.phone, "vehicle_type": d.vehicle_type, "vehicleType": d.vehicle_type,
            "capacity_kg": d.capacity_kg, "capacityKg": d.capacity_kg, "is_online": d.is_online, "isOnline": d.is_online,
            "status": d.status, "approved": d.status == "approved", "village_id": d.village_id, "villageId": d.village_id,
            "licence_photo_url": d.licence_photo_url, "upi_id": d.upi_id or "",
            "vehicle_number": d.vehicle_number or "", "vehicleNumber": d.vehicle_number or "",
            "licence_number": d.licence_number or "", "licenceNumber": d.licence_number or "",
            "licence_expiry": d.licence_expiry.isoformat() if d.licence_expiry else None,
            "licenceExpiry": d.licence_expiry.isoformat() if d.licence_expiry else None,
            "rating": d.rating, "rating_count": d.rating_count or 0, "ratingCount": d.rating_count or 0}

def refund_out(o):
    """What the shop still owes the farmer and how far it is (#710). The
    delivery fee is between farmer and driver, so it is part of it only when
    the shop wasted a fee paid first (door_payment.refund_amount)."""
    status = o.refund_status if o.refund_status != "not_due" else None
    return {"refund_status": status, "refund_paise": refund_amount(o) if status else 0,
            "refund_method": o.refund_method if status else None,
            "refund_updated_at": iso(o.refund_updated_at) if status else None,
            "cancel_reason": o.cancel_reason, "cancelled_by": o.cancelled_by,
            "payment_refused": o.payment_refused_at is not None}

def order_out(o, farmer=None, shop=None, village=None, driver=None, viewer=None,
              stock_by_product=None, bags=None):
    """viewer: farmer|shop|driver|driver_offer|admin. Codes are secrets the
    *other* party must present, so they are never serialised to the verifier:
    pickup_code -> farmer (+assigned driver once paid, to show at shop);
    delivery_otp -> farmer only. Unassigned drivers browsing offers get no
    farmer name/phone/address/UPI/bill. Default viewer=None = most redacted.

    stock_by_product (#773): {product_id: ShopStock} for the order's own
    shop, passed only for the shop viewer so a requested order can show
    stock on hand vs ordered qty before Accept. Read-only display data;
    absent row / other viewers -> null, never an invented number.

    bags: {bag_photo_id: (BagPhoto, unit)} for the items' photos (#810)."""
    shown = (bags or {}) if viewer in ("farmer", "shop", "admin") else {}
    def bag(i):
        if i.bag_photo_id not in shown: return None
        photo, unit = shown[i.bag_photo_id]
        return {**bag_photo_out(photo, signed=True), "unit": unit}
    def stock_fields(i):
        row = (stock_by_product or {}).get(i.product_id) if viewer == "shop" else None
        qty = row.qty if row else None
        out = bool(row.out_of_stock) if row else None
        return {"stock_qty": qty, "stockQty": qty,
                "stock_out_of_stock": out, "stockOutOfStock": out}
    items = [{"product_id": i.product_id, "productId": i.product_id, "product_name": i.product_name,
              "productName": i.product_name, "qty": i.qty, "price_paise": i.price_paise, "pricePaise": i.price_paise,
              "weight_kg": i.weight_kg, "weightKg": i.weight_kg, "bagPhoto": bag(i), **stock_fields(i)} for i in o.items]
    full = viewer in ("farmer", "admin")
    offer = viewer == "driver_offer"
    pickup = o.pickup_code if (full or (viewer == "driver" and o.state in
                                        ("paid", "ready", "out_for_delivery"))) else ""
    # Fee first: the farmer too sees the code only once the shop has the money.
    delivery_otp = o.delivery_otp if full and code_visible(o) else ""
    # Only while the fee is being paid, and only to the farmer who pays it.
    driver_upi = (driver.upi_id or "") if (driver and full and paying_fee(o)) else ""
    # Google-only farmers have no login phone; use the contact mobile they gave (#269).
    farmer_phone = (farmer.phone or farmer.contact_phone or "") if (farmer and not offer) else ""
    farmer_name = (farmer.name or "") if (farmer and not offer) else ""
    address = o.address if (full or viewer == "driver") else None
    shop_upi = (shop.upi_id or "") if (shop and viewer in ("farmer", "admin", "shop")) else ""
    bill = o.bill_photo_url if not offer else None
    # Navigation: shop pin for everyone who may drive there; the exact drop
    # pin only once the trip is the viewer's (offers get the village centre
    # via distance only, never the farmer's own pin).
    shop_lat = shop.lat if shop else None
    shop_lng = shop.lng if shop else None
    drop_visible = full or viewer == "driver"
    drop_lat = o.drop_lat if drop_visible else None
    drop_lng = o.drop_lng if drop_visible else None
    if o.drop_lat is not None and shop_lat:
        distance = haversine_km(shop_lat, shop_lng, o.drop_lat, o.drop_lng)
    elif village and shop_lat:
        distance = haversine_km(shop_lat, shop_lng, village.lat, village.lng)
    else:
        distance = None
    # Driver reports are for the people who have to act on them.
    show_report = viewer in ("farmer", "shop", "driver", "admin")
    # Handover proof can show where the farmer lives, so it goes only where
    # the drop point already goes: the farmer, the assigned driver and admin.
    show_proof = viewer in ("farmer", "driver", "admin")
    return {"id": o.id, "farmer_id": o.farmer_id, "farmer_name": farmer_name,
            "farmerName": farmer_name, "farmer_phone": farmer_phone,
            "farmerPhone": farmer_phone, "shop_id": o.shop_id, "shopId": o.shop_id,
            "shop_name": shop.name if shop else "", "shopName": shop.name if shop else "",
            "shop_phone": (shop.phone or "") if shop else "",
            "shop_upi_id": shop_upi, "shopUpiId": shop_upi, "driver_id": o.driver_id,
            "driver_name": driver.name if driver else None, "driverName": driver.name if driver else None,
            "driver_phone": (driver.phone or "") if (driver and not offer) else "",
            "village_id": o.village_id, "villageId": o.village_id, "village_name": village.name if village else "",
            "villageName": village.name if village else "", "fulfilment": o.fulfilment, "state": o.state,
            "delivery_slot": o.delivery_slot, "deliverySlot": o.delivery_slot,
            "items": items, "item_total_paise": o.item_total_paise, "itemTotalPaise": o.item_total_paise,
            "delivery_fee_paise": o.delivery_fee_paise, "deliveryFeePaise": o.delivery_fee_paise,
            "payment_method": o.payment_method, "paymentMethod": o.payment_method,
            "pay_plan": o.pay_plan, "driver_upi_id": driver_upi,
            "fee_back_at": iso(o.fee_back_at) if show_report else None,
            "bags_paid_at": iso(o.bags_paid_at), "refuse_reason": o.refuse_reason if show_report else None,
            "refuse_note": o.refuse_note if show_report else None,
            "payment_declared": o.payment_declared, "pickup_code": pickup, "pickupCode": pickup,
            "delivery_otp": delivery_otp, "deliveryOtp": delivery_otp, "address": address,
            "bill_photo_url": bill, "billPhotoUrl": bill,
            "reject_reason": o.reject_reason, "dispute_reason": o.dispute_reason, "rating": o.rating,
            "driver_rating": o.driver_rating if viewer in ("farmer", "admin") else None,
            "driverRating": o.driver_rating if viewer in ("farmer", "admin") else None,
            "fee_received": o.fee_received, "feeReceived": o.fee_received,
            "fee_method": o.fee_method, "feeMethod": o.fee_method,
            "shop_lat": shop_lat, "shopLat": shop_lat, "shop_lng": shop_lng, "shopLng": shop_lng,
            "drop_lat": drop_lat, "dropLat": drop_lat, "drop_lng": drop_lng, "dropLng": drop_lng,
            "distance_km": distance, "distanceKm": distance,
            "report_kind": o.report_kind if show_report else None,
            "reportKind": o.report_kind if show_report else None,
            "report_note": o.report_note if show_report else None,
            "reportNote": o.report_note if show_report else None,
            "report_photo_url": o.report_photo_url if show_report else None,
            "reportPhotoUrl": o.report_photo_url if show_report else None,
            "driver_location": driver_location(o) if show_report else None,
            "driverLocation": driver_location(o) if show_report else None,
            "report_at": iso(o.report_at) if show_report else None,
            "reportAt": iso(o.report_at) if show_report else None,
            "return_after": iso(return_after(o)) if show_report else None,
            "returnAfter": iso(return_after(o)) if show_report else None,
            "loaded_at": iso(o.loaded_at), "loadedAt": iso(o.loaded_at),
            # Bag-check proof: parties to the order + admin, like the report
            # photo; never unassigned drivers browsing offers.
            "loading_photo_url": o.loading_photo_url if show_report else None,
            "loadingPhotoUrl": o.loading_photo_url if show_report else None,
            "delivered_at": iso(o.delivered_at), "deliveredAt": iso(o.delivered_at),
            "handover_photo_url": o.handover_photo_url if show_proof else None,
            "handoverPhotoUrl": o.handover_photo_url if show_proof else None,
            "handover_location": handover_location(o) if show_proof else None,
            "handoverLocation": handover_location(o) if show_proof else None,
            **(refund_out(o) if viewer in ("farmer", "shop", "admin") else {}),
            "driver_timeout_offer": o.driver_timeout_offer,
            "offer_pickup_or_cancel": o.driver_timeout_offer,
            "shop_deadline": iso(o.shop_deadline), "driver_deadline": iso(o.driver_deadline),
            "payment_deadline": iso(o.payment_deadline),
            "created_at": iso(o.created_at), "createdAt": iso(o.created_at), "updated_at": iso(o.updated_at)}

# Fields never exposed to guests/farmers browsing: licence document path,
# UPI id (shown only on an order after acceptance), subscription internals.
_SHOP_PRIVATE = {"document_url", "upi_id", "upiId", "subscription_status", "subscription_plan"}

def shop_out_public(s, distance_km=None):
    return {k: v for k, v in shop_out(s, distance_km).items() if k not in _SHOP_PRIVATE}
