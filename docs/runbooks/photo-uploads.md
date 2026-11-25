# Photo uploads (direct to storage)

Shoppers' photos (product submissions, replacement photos, report photos) never pass through the app server in a request.

## How it works

1. The browser shrinks and redraws the photo as a fresh JPEG (`lib/direct-upload.ts`).
2. It asks `POST /api/uploads` for a **ticket**: one photo, a declared type (JPEG/PNG/WebP) and exact size, at most 10 MB, valid for 10 minutes, HMAC-signed and bound to the account. Limits: `UPLOADS_DAILY_LIMIT` per account per day (default 60), 120 per IP per hour.
3. It `PUT`s the photo to a **presigned URL** for `quarantine/<uuid>.upload` in the private bucket. Content-Type and Content-Length are part of the signature, so the bucket refuses any other size or type.
4. The form (`/api/submissions`, `/api/submissions/<id>/photo`, `/api/reports`) sends only the ticket. These routes accept only small url-encoded bodies, never multipart.
5. The server checks the ticket belongs to this account and hasn't been used, reads the object, **deletes it from quarantine**, then runs `cleanPhoto`: detects the type from the bytes, enforces pixel limits, re-encodes to WebP and drops all metadata (GPS, phone model). Only the cleaned copy is stored (`photos/<uuid>.webp`) and shown, and only to its owner and staff.

Bots: sign-in is required, tickets are rate-limited, and the submit form has a Turnstile check.

Locally and in e2e (`STORAGE_DRIVER=local`), `PUT /dev/uploads` stands in for the bucket and enforces the same ticket, size and type rules. It returns 404 in a real production deployment.

## Bucket setup (once per environment)

**CORS**: allow the app to PUT:

```json
[{ "AllowedOrigins": ["https://nutrilens.ng"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 600 }]
```

**Lifecycle**: expire anything left in quarantine (abandoned uploads):

- AWS S3: rule with prefix `quarantine/`, expire current versions after 1 day.
- Cloudflare R2: Object lifecycle rule, prefix `quarantine/`, delete after 1 day.

**Public access**: keep it blocked. Nothing in the bucket is ever served directly.

Set `S3_UPLOAD_ORIGIN` to the origin the presigned URLs use (production refuses to start without it). Check it by uploading a photo on `/submit` with the browser's network tab open: the `PUT` should go to that origin and return 200.

## Optional: malware scanning

Re-encoding already discards anything that isn't pixels. If you want a scanner as well (for example GuardDuty Malware Protection for S3, or a ClamAV Lambda on `quarantine/`), have it delete flagged objects. `takeUpload` then finds nothing and asks the shopper to choose the photo again.
