# Image Verification — Initial Checks, Manual Approval Final

Issue #656. Status: Phase 1 implemented (deterministic checks only). Phases 2–3 are a plan with
decision gates, not commitments. Research sources accessed 2026-12-23; see [Sources](#sources).

## 1. Purpose and non-negotiable rule

Uploaded images in RythuLink are evidence a human admin reviews: shop licence photos, shop/product
(bag) photos, order bills, and loading/handover photos. Verification exists to catch obvious
problems early, guide a retake while the uploader is still present, and sort the admin queue —
nothing more.

**Initial verification only. Manual approval is final.**

- No check in any phase auto-approves or auto-rejects a shop, a driver, an order, a licence, or a
  payment. Ever.
- The strongest automated outcome is "looks fine, still needs a human" (`pass`) or "a human should
  look first" (`warn` / `manual_review`).
- A `warn` must never block submission. A farmer/shop/driver with a cheap phone, bad light, or an
  unusual-but-genuine document must always be able to submit and reach a human.
- The only hard rejection is a file that is not a readable image at all
  (corrupt/truncated/unsupported bytes) — HTTP 422 — because there is nothing for a human to review.
  Even then the message is "retake/re-upload", never an accusation.
- Reason codes are shown to admins as triage hints and to uploaders as retake guidance. They are not
  findings of fraud. Wording must stay neutral ("photo looks blurry", not "fake document").

## 2. Pain-point matrix

Legend: **P1** = Phase 1 deterministic (implemented), **P2** = Phase 2 own classifier (planned),
**P3** = Phase 3 on-device OCR field matching (planned), **M** = manual review (always the decider).

| Pain point | P1 deterministic | P2 classifier | P3 OCR match | Manual |
|---|---|---|---|---|
| Wrong image entirely (selfie instead of licence, random photo) | — (cannot tell content) | Flag likely class ≠ expected purpose → `warn` | No expected fields found → flag | Decides; asks for correct photo |
| Blur | Laplacian-variance sharpness → `warn` + retake tip | — | Low OCR confidence → flag | Decides if readable enough |
| Too dark / overexposed | Mean luminance + clipped-pixel share → `warn` | — | Low OCR confidence → flag | Decides |
| Glare / flash hotspot | Saturated-region share → `warn` | — | Missing fields in glare area → flag | Decides |
| Cropped / document edges cut off | Aspect + edge-density heuristics only (weak) → at most `warn` | Document-vs-scene class helps a little | Expected fields missing → flag | Decides; main defence |
| Low resolution | Min dimension / megapixel floor per purpose → `warn` | — | OCR fails → flag | Decides |
| Screenshot instead of photo (incl. WhatsApp-forwarded bill) | PNG + exact screen-like dimensions heuristic → `warn` only | `screenshot` class → `warn` | Fields may still match; date check helps | Decides; screenshots are a prompt to ask, not proof of fraud |
| Old bill reused for a new order | Duplicate hash vs prior uploads (below) | — | Bill date ≠ order date → flag | Decides |
| Duplicate reuse (same licence/bill/bag photo across shops/orders) | SHA-256 exact match + perceptual hash near-match → `manual_review` | — | Same licence no. on two shops → flag | Decides; legitimate re-uploads happen (retake, renewal) |
| Licence number absent / unreadable | — | `licence` class present/absent only | Licence no. not found → flag | Reads it; decides |
| Licence expired | — | — | Expiry date parsed & past → flag | Confirms date; decides |
| Licence belongs to another shop (name mismatch) | — | — | Shop name fuzzy-match vs registered name → flag | Decides |
| Bill total ≠ order total | — | — | Total parsed vs order total → flag | Decides (discounts, partial bills are real) |
| Bill items ≠ ordered items | — | — | Item/grade strings vs order lines → flag | Decides |
| Bill date mismatch | — | — | Date parsed vs order date → flag | Decides |
| Bag brand / grade / pack-size mismatch vs listing | — | `bag` class only (not which bag) | Brand/grade/pack text vs product → flag | Decides; printed bag text is often partial |
| Loading / handover: bag count wrong | — | `loading-handover` class only; **no counting** | — | Counts bags in photo; decides. Automated counting is out of scope until separately justified |
| Admin triage overload | Status + reason codes sort queue: `manual_review` first, then `warn`, then `pass` | Class + confidence added to sort/filter | Match/mismatch flags added | Works the queue; every item still human-approved |
| Retake guidance at upload time | Immediate, specific tips per reason code (EN/TE) | "This looks like a bill, not a licence" | "Licence number not readable — move closer" | Fallback when guidance fails |
| Slow 3G upload size | Client downscales/recompresses before upload (target ≤ ~500 KB typical); server enforces max bytes | On-device inference adds no upload | On-device OCR adds no upload; only flags sent | — |
| HEIC (iPhone default) / PDF licence | Accepted, stored, routed `manual_review` (no pixel checks) | Skipped until transcoded | Skipped / native reader may handle HEIC on-device | Opens and decides; client should prefer JPEG transcode when available |
| Privacy: EXIF GPS, faces, OCR text | EXIF stripped/not stored; no OCR in P1 | No new retention (class + confidence only) | OCR text **not retained by default**; only match flags stored (§6) | Sees image only for the review purpose |
| Copyrighted manufacturer bag images used as product photos | Duplicate hash catches reuse of the *same* file across shops | `bag` class cannot tell own photo vs catalogue shot | — | Decides; policy is shop/admin own bag photos (see product-image research). Do not copy/hotlink manufacturer/retailer photos |

Reading the matrix honestly: Phase 1 catches *quality and reuse* problems. It cannot tell what an
image *is*. Content questions (wrong image, licence/bill/bag mismatch) stay manual until Phases 2–3
earn their way in through the gates in §8.

## 3. Phase 1 — deterministic checks (implemented)

### 3.1 Contract

Each upload declares a **purpose**; checks and thresholds are per-purpose because a licence needs
readable small print and a handover photo does not:

| Purpose | Example | Strictness |
|---|---|---|
| `shop_licence` | Fertiliser dealer licence photo | Highest (small print) |
| `shop_photo` / `product_bag` | Shop front, fertiliser bag | Medium |
| `order_bill` | Shop's bill for an order | High (amounts/dates) |
| `loading_handover` | Bags loaded / handed over | Low–medium (count by eye) |
| `person_selfie` | Driver/shop person photo, if used | Medium |

Request: image bytes + purpose (+ owning entity reference). Response/record fields (names
illustrative of the contract; backend code is the source of truth):

- `status`: `pass` | `warn` | `manual_review`
- `reason_codes`: list, e.g. `blurry`, `too_dark`, `glare`, `low_resolution`, `possible_screenshot`,
  `duplicate_exact`, `duplicate_near`, `unsupported_format_manual_review`
- `width`, `height`, `format`, `byte_size`
- `sha256` (exact-duplicate detection), `phash` (near-duplicate)
- measured metrics (sharpness, luminance, …) for admin display and later threshold tuning — numbers,
  not image content
- `checked_at`, `checker_version` (so old results stay explainable after thresholds change)

### 3.2 Checks and threshold concept

All checks are classical image statistics — no ML, no OCR, no network calls, milliseconds on CPU:

1. **Decode or 422.** Bytes must decode as a supported image. Corrupt/truncated/non-image → 422 with
retake guidance.
2. **Dimensions / resolution floor** per purpose (e.g. licence needs enough pixels for small print;
handover needs less).
3. **Sharpness** (variance of Laplacian or equivalent) → `blurry`.
4. **Exposure**: mean luminance and share of near-black / near-white clipped pixels → `too_dark` /
`overexposed` / `glare`.
5. **Screenshot heuristic**: PNG format and/or exact common screen dimensions →
`possible_screenshot` (`warn` only; a genuine document scan can look identical).
6. **Duplicates**: SHA-256 exact match against prior uploads, and perceptual-hash Hamming distance
below a small threshold for near-duplicates (recompressed/cropped copies) → `manual_review`. Scope
the comparison (same purpose; ideally across shops for licences/bills) and never auto-accuse: the
same owner re-uploading after a rejection is expected.
7. **HEIC/PDF**: accepted and stored, pixel checks skipped, status forced to `manual_review` with
`unsupported_format_manual_review`. Prefer client-side JPEG transcode where the platform offers it;
never reject a licence just for being a PDF.

Thresholds are **concepts to calibrate on real uploads**, not truths: start permissive (warn rarely,
only on clearly bad images), log the metric distribution per purpose, and tighten only from labelled
admin outcomes. Every threshold change bumps `checker_version`. A threshold that warns on >~10–15%
of genuine uploads is a UX bug, not rigour — it trains users to ignore tips.

### 3.3 Statuses

- `pass` — no deterministic problem found. Still queued for manual approval; may be sorted last.
- `warn` — quality problem likely; uploader gets retake guidance and may retake or submit anyway.
  Admin sees reason codes.
- `manual_review` — duplicate suspected, HEIC/PDF, or anything the checker cannot assess. Admin
  looks first.
- (422) — not a readable image; nothing stored as evidence.

### 3.4 Privacy in Phase 1

- EXIF (GPS, device, timestamps) is stripped on ingest and not stored or shown. Location of a
  farmer's home is not needed to verify a bill.
- No OCR, no face recognition, no content classification.
- Stored: the image (in object storage, §7), hashes, dimensions, metrics, status, reason codes.
  Hashes are for duplicate detection within RythuLink only.
- Access: admins for review; the uploader for their own uploads. No public URLs for
  licence/bill/selfie images.

## 4. Phase 2 — own MobileNetV3-Small classifier (planned)

Goal: answer one narrow question — "does this image look like the kind of thing the purpose
expects?" — to warn on wrong-image uploads and help triage. Not identity, not authenticity, not
counting.

### 4.1 Classes

`licence`, `bill`, `bag`, `loading_handover`, `person_selfie`, `screenshot`, `blank_other`. Seven
classes, deliberately coarse. Brand/grade/licence-number questions belong to Phase 3/manual, not to
this classifier. `blank_other` absorbs walls, floors, pockets, and everything unanticipated so the
model is never forced to call a random photo a licence.

### 4.2 Why MobileNetV3-Small

Verified 2026-12-23 (see Sources): the ImageNet 1000-class MobileNetV3-Small is ~2.5M parameters,
0.06 GFLOPs, ~9.7–9.8 MB fp32; with the 1000-class head replaced by a small head, published ONNX
exports land around ~5.8–6.1 MB fp32. That is small enough for the 1 GiB container and for on-device
bundling, and CPU inference at 224×224 is comfortably in the tens-of-ms range on modest hardware
(exact latency must be measured on our container and target phones — published figures are on other
hardware). Prefer fp32 or fp16 first; int8 post-training quantization of MobileNetV3-Small is known
to be finicky and can destroy accuracy if done naively — only with quantization-aware training and a
measured win.

### 4.3 Dataset: ours, consented, labelled by review

No off-the-shelf model knows a Telangana fertiliser licence from a shop bill (see §7). The dataset
must come from RythuLink itself:

- **Source**: uploads that already went through manual review, reused for training **only with
  consent** captured in the upload/terms flow, plus admin-taken reference photos (own bag photos,
  sample licences with permission). Consent and purpose must be explicit; licence/selfie images are
  sensitive.
- **Labelling workflow**: admin review screen gains a required structured outcome — true class (the
  7 above) + reason codes (the Phase 1 codes plus `wrong_image`, `expired`, `mismatch_shop`,
  `mismatch_total`, …). Labelling is a by-product of review admins already do, not a separate
  project. A second admin spot-checks a sample; disagreements are discussed, not averaged away.
- **Synthetic augmentation** (multiplies real data, never replaces it): rotation/perspective warp,
  blur, brightness/glare gradients, JPEG artefacts, crops, screenshot framing (status bar/borders),
  downscale-upscale. Caution from published experience: models trained mostly on clean synthetic
  documents can collapse on real phone photos — keep a real-only held-out test set and report
  metrics on it separately.
- **Splits**: split by shop/uploader, not by image, so near-identical photos of the same licence do
  not leak between train and test. Deduplicate by phash before splitting.
- **Size targets** (real images per class, before augmentation): pilot signal at ~200–300/class; a
  model worth shadow-testing at ~500–1,000/class; production-warn quality likely needs 1,000+/class
  for the hard classes (`licence` vs `bill` vs `screenshot`). Rare classes (`person_selfie`) may
  stay smaller with class weighting. These are planning targets, not guarantees — the gate is
  measured metrics (§4.5), not image count.
- **Storage**: dataset lives in R2 (§7) with a manifest (image id, class, consent flag, source,
  split). No consent flag, no training use. Deletion requests remove the image from the dataset
  manifest and future training runs.

### 4.4 Training and serving budget

- Fine-tune from ImageNet-pretrained MobileNetV3-Small (head replaced, then unfreeze progressively).
  Check base-weights licence before any commercial use (§7) — torchvision code is BSD-3-Clause, but
  its docs warn pretrained weights may carry terms derived from the training dataset (ImageNet);
  that question must be answered explicitly, not assumed.
- Export ONNX, opset pinned, input 224×224, preprocessing baked into the serving code and versioned
  with the model.
- **Server option**: ONNX Runtime in the existing container (¼ vCPU, 1 GiB). Budget: model ≤ ~10 MB
  on disk, inference p95 ≤ ~300 ms/image at ¼ vCPU, added RSS ≤ ~150 MB, one inference at a time
  (queue, don't parallelise). Measure on the real container; if it does not fit, serve on-device
  only.
- **On-device option**: bundle the ~6 MB model in the native build (Phase 3 already forces a native
  build); warn before upload, saving a 3G round-trip. Server re-checks on receipt regardless —
  client results are advisory and spoofable.
- Model file is versioned (`image_classifier_vN.onnx` + metrics card); rollback is a config change,
  not a deploy.

### 4.5 Thresholds, calibration, evaluation, guardrails

- **Shadow mode first**: run on real uploads, log predictions, show nothing to users or admins.
  Compare against admin labels for at least a few hundred reviewed uploads per common class before
  any UI exposure.
- **Metrics**: per-class precision/recall and confusion matrix on the real-only, shop-split test
  set; calibration (predicted confidence vs observed accuracy — apply temperature scaling if
  needed); slice by purpose and by phone-quality proxy (resolution) so cheap-phone users are not
  warned more.
- **Decision rule**: warn only when predicted class ≠ expected purpose class **and** confidence ≥ a
  high per-class threshold (start ~0.85–0.90, tuned from shadow data). Low confidence = silence, not
  a warning.
- **False-reject guardrail**: the classifier can only add a `warn`/reason code. It cannot block
  submission, change `pass`→reject, or approve anything. Target: false-warn rate on genuine correct
  uploads < ~2–3% in shadow data before enabling user-facing warnings; if a class cannot meet it,
  that class stays admin-only or off.
- **Active learning**: admin-labelled disagreements and low-confidence cases are the most valuable
  new training data — prioritise labelling review there, retrain on a cadence, and re-run the full
  evaluation before each promotion. No silent model swaps.

## 5. Phase 3 — on-device OCR field matching (planned)

Goal: compare *fields* (licence number/expiry, bill total/date/ items, bag brand/grade/pack) against
what RythuLink already expects, and flag match/mismatch for the admin. OCR output is a hint with
error bars — printed bills are crumpled, faded, and partly Telugu; a mismatch flag means "look",
never "fraud".

### 5.1 Engine choice (verified 2026-12-23)

- **Android — ML Kit Text Recognition v2 (Latin)**: bundled model adds about 4 MB per script per
  architecture; unbundled adds about 260 KB and downloads the model via Google Play services before
  first use (Google's own figures). Latin script covers licence numbers, amounts, dates, and English
  brand/grade text; it does not read Telugu — plan field extraction around numbers/Latin tokens, and
  treat Telugu-only fields as manual. Bundled is preferred for offline-first field use despite size;
  decide with real APK/AAB size in hand.
- **iOS — Apple Vision** (`VNRecognizeTextRequest`, iOS 13+): built into the OS, on-device, no model
  download or size cost.
- Both require **native code, therefore a development/production build — not Expo Go** (Expo Go
  contains a fixed set of native modules; ML Kit/Vision bridges are custom native code). Phase 3 is
  gated on the native-build/Play Store path, not on OCR research. Keep a graceful no-OCR fallback
  for any build without the module: upload proceeds exactly as Phase 1/2.

### 5.2 Field matching design

- Extract candidate tokens on-device; normalise (strip spaces/ punctuation in licence numbers, parse
  amounts/dates in common Indian formats, tolerate OCR confusions like 0/O, 1/l in constrained
  fields only).
- Compare against expected values already in RythuLink: licence number + expiry vs shop record; bill
  total/date/items vs order; bag brand/grade/pack vs product listing.
- Send/store **flags only** by default: per-field `match` / `mismatch` / `not_found` /
  `low_confidence`, plus engine + version. **No OCR text retention by default** — the image itself
  is already retained for manual review; a second copy of its text (licence numbers, names) is extra
  sensitive data with no current need. If a future feature needs OCR text (e.g. pre-filling a
  licence number for admin confirmation), that is a separate decision with consent, retention limit,
  and access control.
- Uploader guidance is immediate and specific: "licence number not readable — move closer, avoid
  glare", with submit-anyway always available.
- Evaluate like Phase 2: shadow mode, per-field match/mismatch/not-found rates against
  admin-confirmed values, false-mismatch guardrail before user-facing warnings. Expiry parsing
  deserves special care: a misread year must not label a valid licence expired — flag as
  `check_expiry`, let the human read it.

## 6. Privacy summary (all phases)

- Collect the minimum: image + hashes + metrics + flags.
- Strip EXIF; never store GPS. No face recognition, no biometric templates, no OCR text retention by
  default.
- Licence/bill/selfie images: authenticated access only, no public or guessable URLs, access logged
  for admin views.
- Training reuse only with explicit consent; honour deletion.
- Retention: define per-purpose retention (e.g. handover photos shorter than licence records) before
  volume grows; deletion removes image + derived flags, keeping only the audit fact that a review
  happened.
- Tell users plainly, in EN/TE, what is checked automatically and that a person makes the final
  decision.

## 7. Why not CLIP, server PP-OCR, or an off-the-shelf classifier now

- **CLIP ViT-B/32 (zero-shot)**: verified sizes are ~88–89 MB for the int8 vision encoder alone and
  ~154–156 MB for the full quantized model — an order of magnitude larger than MobileNetV3-Small,
  before runtime memory, on a ¼ vCPU / 1 GiB container or a low-cost phone on 3G. Zero-shot prompts
  also give uncalibrated scores for classes CLIP never saw (Telangana dealer licence vs shop bill),
  with no labelled data to validate against. Revisit only if we have labelled data showing it beats
  our own classifier *and* a serving budget that fits it.
- **Server-side PP-OCRv6 tiny**: the models are small (~6.3 MB detection+recognition published; ~6.6
  MB on disk decimal), but a December 2026 CPU benchmark of the Python PaddleOCR stack measured
  ~1.2–1.3 GB peak process RAM — over the whole 1 GiB container, before the API itself. That figure
  is stack-specific (other runtimes report far lower memory), so the honest claim is: *as a Python
  service in our current container it does not fit; a lean ONNX/ncnn sidecar might, but that is a
  new service to run and secure.* On-device ML Kit/Vision (Phase 3) gets OCR with zero server RAM
  and no image leaving the phone for OCR, so server OCR is not the next step.
- **Existing document/photo classifiers**: published models are trained on other domains (e.g.
  RVL-CDIP office scans, synthetic ID/invoice renders, Indonesian receipts) with varying and
  sometimes unclear training-data/licence terms; some document their data and licence well, but none
  is trained or validated on Telangana fertiliser licences, shop bills, or bag photos, and several
  warn explicitly about out-of-distribution phone photos. Using one unvalidated would swap "manual
  review" for "confidently wrong triage". They may be useful as pretraining or augmentation
  references after a licence check — not as a production verifier without our own labelled
  evaluation.
- **Base-weights licence check (applies to Phase 2 too)**: torchvision code is BSD-3-Clause;
  torchvision warns pretrained weights may have terms derived from their training dataset
  (ImageNet). Before shipping a fine-tuned model commercially, record the exact weights source, its
  stated licence, and the ImageNet-terms assessment — or train from a base whose weights licence is
  unambiguous. Do not copy this paragraph as legal advice; it is a checklist item.

### R2 prerequisite

Durable object storage (Cloudflare R2) is a prerequisite for Phases 2–3 and for trusting Phase 1 at
volume: uploads currently risk sitting on ephemeral container disk. Without durable storage there is
no reliable evidence image for manual review, no duplicate-detection history, and no consented
dataset to train or evaluate on. Provision R2 (private bucket, signed admin access,
lifecycle/retention rules) before collecting training data.

## 8. Rollout steps and decision gates

1. **Phase 1 live** (done): deterministic checks, statuses, reason codes, retake guidance, admin
triage sort. Gate to proceed: reason-code rates per purpose are sane (no code firing on a large
share of genuine uploads) and admins confirm the queue sort helps.
2. **R2 provisioned** + retention/consent wording (EN/TE) + admin structured labelling (true class +
reason codes). Gate: uploads durable; consent captured; labelling happening as part of normal
review.
3. **Dataset v1** from consented reviewed uploads; shop-split, real-only test set frozen. Gate:
per-class counts near §4.3 pilot targets or an explicit decision to wait for more volume.
4. **Classifier shadow mode** (server or on-device). Gate: per-class precision/recall + false-warn
rate on shadow data meet §4.5 targets; latency/RSS measured within budget on the real
container/phones; base-weights licence recorded.
5. **Classifier warnings on** (admin first, then uploader guidance), still warn-only. Gate:
false-warn rate stays under target in production; rollback path tested.
6. **Native build** (Play Store path) with ML Kit/Vision OCR in shadow mode: flags logged, not
shown. Gate: per-field match/mismatch accuracy vs admin-confirmed values; Telugu/ Latin limits
documented from real bills/licences.
7. **OCR flags on** for admin, then uploader guidance. Gate: false-mismatch rate acceptable per
field; no OCR text retained; fallback verified on builds without the module.
8. **Revisit** CLIP/server OCR/counting only with labelled data proving a gap Phases 1–3 cannot
close, and a budget that fits.

At every gate, "stop here" is a valid outcome. Manual review with good triage (Phase 1) is already a
working system; each later phase must prove it saves admin time or catches real problems without
punishing genuine users on cheap phones.

## Sources

All accessed 2026-12-23. Figures are as published by each source; hardware-specific numbers must be
re-measured on RythuLink's container and target phones before relying on them.

- MobileNetV3-Small size/params: torchvision docs — 2,542,856 params, 0.06 GFLOPs, 9.8 MB file size.
  https://docs.pytorch.org/vision/0.19/models/generated/torchvision.models.mobilenet_v3_small.html
- MobileNetV3-Small ONNX ~9.71 MB float, 2.54M params (Qualcomm model card). https://huggingface.co/qualcomm/MobileNet-v3-Small
- Small-head MobileNetV3-Small ONNX exports ~5.8 MB (3-class) and ~6.08 MB (6-class), incl.
  int8-quantization caution. https://huggingface.co/vivekkaushal/DocRex and
  https://huggingface.co/LeoYan/recyclenet-mobilenetv3
- CLIP ViT-B/32 int8 vision encoder 88.6 MB, text encoder 64.1 MB (file listing). https://huggingface.co/mdhvg/CLIP-ViT-B-32-laion2B-s34B-b79K-ONNX/tree/main
- CLIP ViT-B/32 full quantized ONNX ~154 MB / 156 MB total download (Xenova export). https://ai.hjlabs.in/models/xenova/clip-vit-base-patch32
- PP-OCRv6 tiny 6.3 MB published (det 1.9 + rec 4.4), tiers and languages.
  https://paddleocr.dev/models and official module docs
  https://www.paddleocr.ai/main/en/version3.x/module_usage/text_recognition.html
- PP-OCRv6 tiny CPU benchmark: 6.6 MB on disk, 1.2–1.3 GB peak process RAM (Python PaddleOCR 3.8.0,
  measured 2026-12-05; single independent benchmark — treat as stack-specific).
  https://paddleocr.dev/benchmarks#engines
- ML Kit Text Recognition v2 Android: ~260 KB unbundled / ~4 MB bundled per script per architecture
  (Google). https://developers.google.com/ml-kit/vision/text-recognition/v2/android
- Apple Vision text recognition: on-device, `VNRecognizeTextRequest` iOS 13+ (Apple).
  https://developer.apple.com/documentation/vision/recognizing-text-in-images and
  https://developer.apple.com/documentation/vision/vnrecognizetextrequest?language=objc
- Expo Go cannot use custom native code; development build required (Expo). https://docs.expo.dev/faq/
- Off-the-shelf document classifiers are domain-specific (examples: RVL-CDIP-trained,
  synthetic-document-trained with real-photo caveats, CORD-receipt-trained).
  https://huggingface.co/arpit-gour02/document-classification ,
  https://huggingface.co/krishBSSPL/lipiocr-classifier ,
  https://huggingface.co/HasanALhomsi/layoutlmv3-cord-invoice
- torchvision BSD-3-Clause code; pretrained-weights/ImageNet terms caution. https://huggingface.co/hugocornellier/animal_detection-models

Unverified / softened claims: exact MobileNetV3-Small latency on our ¼ vCPU container and low-cost
Android phones (must measure); PP-OCR RAM under a lean non-Python runtime in our container (not
measured — only the Python-stack figure above is sourced); commercial clearance of
ImageNet-pretrained base weights (open checklist item, §7); dataset-size targets in §4.3 are
planning estimates, not sourced guarantees.
