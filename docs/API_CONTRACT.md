# API contract (shared by backend, apps, admin)

Base `/api/v1` (live: `https://rythulink-api.onrender.com/api/v1`).
JSON. Bearer JWT. Roles: farmer, shop, driver, admin. Role-checked endpoints
are noted; catalogue/directory reads are public (guest browsing).
Errors: `{detail: string}` with 4xx — except FastAPI 422 validation, where
`detail` is a list of `{loc, msg, type}`. Money: integer paise. IDs: UUID
strings. Times: ISO-8601 UTC. Pagination: `?limit=&offset=` where noted.
Request bodies are snake_case. Responses carry BOTH snake_case and
camelCase for most fields; nullable fields really are null (unclaimed
directory shops: no authorisation expiry/village/phone). Clients should
normalise via `normaliseShop/normaliseProduct/normaliseOrder/normaliseDriver` in
`packages/api` rather than reading raw rows.

## Auth
- POST /auth/register {name, phone, password, role, village_id?} -> 201
  {access_token, token_type, user}; 409 if phone+role already registered.
  Role `admin` additionally requires the phone in `ADMIN_PHONES`.
- POST /auth/login {phone, password, role} -> {access_token, token_type,
  user}; 401 wrong credentials, 403 non-allowlisted admin phone, 429 after
  10 failures/15min. This is the admin panel login.
- POST /auth/password/reset {phone, role, code, new_password} -> same as
  login (new session). `code` is the 8-digit one-time code an admin issued
  (interim path while SMS is parked). Every failure is 400 "Invalid or
  expired reset code" (no account enumeration); 422 password < 6 chars; 429
  rate limit. A reset signs out all earlier sessions of that account (their
  tokens return 401).
- POST /auth/google {id_token, role} -> same; 503 until GOOGLE_CLIENT_IDS set.
  The ID token is verified server-side (audience must be one of
  GOOGLE_CLIENT_IDS). farmer/shop/driver: signs in the account linked to that
  Google account, else creates a new one (no shop/driver rights until
  register + admin approval, as with a phone account). admin: only an active
  admin already linked via POST /me/google whose phone is still in
  ADMIN_PHONES; never creates or email-links an admin (403 otherwise).
- POST /me/google {id_token} (signed in) -> {linked, user}: links Google to
  this account so the same account is reached by Google later. 409 if this
  Google account is already on another account of the same role, or this
  account has a different Google account; 401 bad token; 503 unconfigured.
- DELETE /me/google -> {linked: false, user}; 409 when the account has no
  password (it could not sign in again).
- `user` objects carry `google_linked` and `has_password` (booleans only).
- POST /drivers/register takes optional `phone` (contact mobile farmers
  call); required when the account has no phone (Google-only).
- POST /auth/otp/request {phone} -> {sent, mock_otp? (dev only)} (SMS parked
  on DLT registration; production returns an error until a provider is set)
- POST /auth/otp/verify {phone, code, role} -> {access_token, user}
- GET /me ; DELETE /me (account deletion) ; POST /me/push-token
  {token?, lang?: en|te, off?: bool}: token registers this phone, lang picks
  the language of farmer alerts (may come alone), off stops pushes.
- GET /me/alerts?limit= -> newest first [{id, title, body, order_id, pushed,
  created_at}]. The farmer app rings from it while it is open.
- GET /app/version -> {min_version, latest_version} (forced update)

## Catalogue (farmer)
- GET /villages?limit=500 ; GET /mandals ; GET /products?limit=200 ;
  GET /products/{id} ; GET /products/{id}/shops?village_id=&lat=&lng=
  (only approved shops, unexpired authorisation; price, stock, distance_km,
  stock_updated_at) ; GET /shops/{id} ; GET /shops/nearby?lat=&lng=&village_id=
  (approved only) ; GET /shops/directory?limit=500 (public, ALL listings
  incl. unclaimed/pending — 272 pending live; upi/document/subscription
  fields stripped; browsable, not orderable)
- POST /delivery-fee/quote {shop_id, village_id, weight_kg} -> {fee_paise}

## Orders
- POST /orders {shop_id, fulfilment: pickup|delivery, village_id, address?,
  items:[{product_id, qty}], client_key?} -> 201 order (state requested).
  client_key (8-64 of A-Z a-z 0-9 _ -): one per checkout attempt. The same
  farmer sending the same key again gets 200 and the order that exists; the
  same key with another shop or other items is 409.
- GET /orders (own, by role) ; GET /orders/{id}
- POST /orders/{id}/accept (shop; reserves stock atomically)
- POST /orders/{id}/reject {reason} (shop)
- POST /orders/{id}/cancel {not_paid?: bool} (farmer; also pickup-instead
  after driver timeout: POST /orders/{id}/switch-to-pickup). After the farmer
  declared payment it needs not_paid: true ("no money was sent"), and it is
  refused once the shop confirmed the money.
- POST /orders/{id}/shop-cancel {reason, payment_received?: bool} (shop;
  accepted, awaiting_driver, awaiting_payment, paid, ready). payment_received
  is required when the farmer declared a payment the shop has not confirmed.
  If the money came, refund_status becomes due. Reasons out_of_stock and
  damaged do not put the bags back on sale; every other reason does.
- POST /orders/{id}/payment-not-received (shop): the declared payment has not
  come. The farmer gets a fresh 60 minutes; then the order expires.
- POST /orders/{id}/refund-given {method: upi|cash} (shop) ;
  POST /orders/{id}/refund-received {received: bool} (farmer).
  refund_status: due -> given -> received | not_received (-> given again).
  The platform never moves the money, it only records it. refund_paise is the
  item total; the delivery fee is between farmer and driver.
- GET /driver/offers ; POST /orders/{id}/driver-accept (driver; capacity check)
- Fee first, bags at the door (delivery only; `pay_plan: "fee_first"` on POST /orders, null = the shop is
  paid before the bags leave). RUTHU holds no money. awaiting_payment asks for the delivery fee: the farmer
  sees `driver_upi_id`, POST /pay {method: upi} declares it, the driver answers with POST /confirm-fee
  (-> paid, `fee_received`) or POST /fee-not-received. The driver needs `upi_id` (register, PATCH /drivers/me)
  to accept. At out_for_delivery /pay declares the bag money and the shop answers with /confirm-payment
  (sets `bags_paid_at`, state unchanged) or /payment-not-received. `delivery_otp` stays empty and /deliver
  answers 409 until `bags_paid_at` is set. POST /orders/{id}/refuse {reason: damaged|wrong_item|expired|
  changed_mind, note?} (farmer, at the door, before paying) -> returning. The driver keeps the fee; for every
  reason but changed_mind the shop owes it (`refund_paise`), as it does after its own shop-cancel.
  /driver-release needs fee_returned: true once a fee was sent; the next driver's fee is paid afresh.
- POST /orders/{id}/driver-location {lat, lng} (assigned driver; only while paid/ready/out_for_delivery/returning; keeps the latest point only). Orders show `driver_location {lat, lng, at}` to that farmer, shop, driver and admin during those states, else null.
- POST /orders/{id}/arriving (assigned driver, out_for_delivery) -> {sent, already_sent}: pushes "Driver is close" to the farmer once per trip.
- POST /orders/{id}/pay {method: upi|cash} (farmer declares; cash pickup only)
- POST /orders/{id}/confirm-payment (shop) -> paid
- POST /orders/{id}/ready {bill_photo_url?} (shop)
- POST /orders/{id}/collect {code} (shop enters pickup/driver code;
  delivery -> out_for_delivery, pickup -> collected)
- POST /orders/{id}/deliver {otp, fee_received: bool} (driver)
- POST /orders/{id}/rate {stars, comment?} ; POST /orders/{id}/dispute {reason}
- POST /orders/{id}/report {kind, note?, photo_url?} (driver). kind: damage, farmer_unavailable, bag_mismatch, breakdown, wrong_items, shop_closed, road_blocked, accident, fee_dispute, emergency. accident and emergency also notify every admin (with the last driver point) and are allowed while returning. A later report never replaces a farmer_unavailable report; it is added to its note.

State machine: requested -(shop accept)-> accepted -(delivery)-> awaiting_driver
-(driver accept)-> awaiting_payment; pickup: accepted -> awaiting_payment.
awaiting_payment -(farmer pay + shop confirm)-> paid -> ready ->
collected | out_for_delivery -> delivered. rejected/cancelled/expired/
disputed as side states. returned after payment sets refund_status due.
A UPI payment the shop has neither confirmed nor refused 24 hours after the
deadline opens a complaint (reason payment_not_checked) for an admin. Timeouts: shop 30 min (opening hours), driver 30 min
(then farmer offered pickup/cancel), UPI payment 60 min. Every timeout/expiry/
cancel/reject releases reserved stock. Reservation is a conditional atomic
update: stock never goes negative, two orders never take the same stock.

## Shop
- POST /shops/register {name, village_id?, authorisation_no,
  authorisation_expiry, upi_id, opening_hours, open_hour, close_hour,
  document_url?, lat, lng, phone?} ; GET /shops/me ;
  PATCH /shops/me {is_open, name, upi_id, opening_hours, open_hour, close_hour}
- GET /shops/me/stock ; PUT /shops/me/stock/{product_id} {qty, price_paise,
  out_of_stock} (price > MRP rejected 422; price > the price printed on the
  live bag photo rejected 422, #801)

## Driver
- POST /drivers/register {name, vehicle_type, capacity_kg, licence_photo_url?, village_id?}
- GET /drivers/me ; PATCH /drivers/me {is_online, capacity_kg, vehicle_type}
- GET /drivers/me/earnings?days=7 (1-31) -> {timezone, from, to, days:[{date, trips, earned_paise, received_paise, pending_paise, cash_paise, upi_paise}], totals:{...}}. Counts delivered trips on the IST day they were delivered; a returned trip counts only when its fee was paid first (#60).

## Admin (Bearer JWT, role admin)
- GET /admin/shops?status= (full rows incl. upi/document) ;
  POST /admin/shops/{id}/approve|suspend
- GET /admin/drivers?status= ; POST /admin/drivers/{id}/approve|suspend
- POST /admin/orders/{id}/delivery-code {reason} -> {code, expires_at} (201): one-time 6-digit code for an out_for_delivery order when the farmer's phone is off; 30 min, single use, replaces earlier codes; audited with the reason, never the code. POST /orders/{id}/deliver accepts it in `otp`.
- GET /admin/trips/live -> {thresholds:{pickup_minutes, delivery_minutes}, trips:[order + minutes_in_state, stuck, stuck_reason (no_driver|not_paid|not_picked_up|delivery_slow|return_slow), has_report]}: active delivery trips, stuck first. POST /admin/orders/{id}/release-driver takes a trip off its driver before pickup.
- POST /admin/products ; PATCH /admin/products/{id} — FULL replace: body is
  the complete ProductIn {name, name_te, category, unit, weight_kg,
  mrp_paise, subsidised, availability_only, description}; sending only
  {mrp_paise} 422s and omitted fields reset to defaults. DELETE same path.
- POST /admin/villages {name, name_te, mandal, lat, lng} ; PATCH/DELETE
  /admin/villages/{id} (PATCH is also full VillageIn)
- GET /admin/fee-rules -> [{id, base_paise, per_km_paise, round_to_paise,
  active}] ; POST /admin/fee-rules (create) ; PATCH /admin/fee-rules/{id} ;
  DELETE /admin/fee-rules/{id}. There is NO PUT /admin/fee-rules.
- GET /admin/orders?limit=&offset= ; GET /admin/disputes ->
  [{id, order_id, reason, status, resolution, created_at,
  order_state_before}] (no farmer/shop names) ;
  POST /admin/disputes/{id}/resolve {resolution, outcome?: continue|refund|
  no_refund}. continue (default) puts the order back where it was. refund and
  no_refund stop it: bags still in the shop go back to stock, bags with the
  driver go to returning first. no_refund is refused for a paid order.
- POST /admin/users/password-reset {phone, role} -> 201 {code, expires_at,
  user:{id,name,phone,role}}. Only after confirming the caller is the account
  owner (e.g. call back the registered number). Code: 8 digits, valid 30 min,
  5 tries, single use; issuing again voids the previous code. Audit-logged
  without the code. 404 no such account, 409 inactive account.
- GET /admin/audit-log?limit=&offset= -> [{id, actor_id, actor_role, action,
  entity, entity_id, detail, created_at}]

## Uploads
- POST /shops/me/stock/{product_id}/bag-photo {upload_id, label_upload_id?,
  company, batch_no? | no_batch:true, printed_price_paise} -> bag photo (#798).
  Own upload, under an hour old, JPEG/PNG/WebP, product already in stock, not
  urea. The server keeps a clean JPEG without location. `state`: live |
  replaced | held (same file as another shop) | hidden (by admin)
- GET /shops/me/bag-photos -> newest photo per product, with state and reason
- GET /bag-photos/{id}/{thumb|front|label} -> public JPEG, live photos only.
  Company, batch and price are the shop's words: never show them as verified
- Every `stock` object (shop offers, public shop stock, own stock) carries
  `bagPhoto`: the live photo, or null (#801)
- Every `stock` object also carries `companyUnknown`. It is true only with
  REQUIRE_BAG_COMPANY=1, for a product with no maker in the catalogue whose
  shop has no live bag photo; POST /orders then answers 422 (#814)
- GET /admin/bag-photos?check&limit&offset -> newest first, any state, with
  shopName, productName, shopPricePaise, unclear, sameAsShops[] (#812)
- POST /admin/bag-photos/{id}/hide {reason: unreadable | wrong_product |
  copied | other, note?} (note is needed for other; the shop reads it)
- POST /admin/bag-photos/{id}/show -> live again, if still the shop's newest
- Every order item carries `bagPhoto` for the farmer, the shop and admin: the
  photo that was live when the farmer ordered, or null, plus `unit`. Its links
  are signed, made fresh on each read, and open in any photo state (#810)
- POST /uploads {filename, content_type} -> {upload_url, file_url}
  (private storage; mock returns local URL when no keys)
