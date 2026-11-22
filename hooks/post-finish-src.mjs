import {
  S3Client,
  CopyObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

function safe(s) {
  return String(s ?? "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function ensureZip(name) {
  if (!name) return "upload.zip";
  return name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`;
}

// Which product an upload is, from the app's Upload-Metadata. App versions
// from before frames existed only upload books and send no productType, so
// a missing one means photobook. Books identify themselves with bookUid,
// frames with frameUid — both are the client-generated id the order item
// was checked out with.
function describeProduct(meta) {
  const productType = meta.productType || "photobook";
  const designUid =
    productType === "photoframe" ? meta.frameUid : meta.bookUid;
  return { productType, designUid };
}

async function main() {
  const BUCKET = process.env.B2_BUCKET;
  const ENDPOINT = process.env.B2_ENDPOINT;

  // Prefer AWS_* but fall back to your B2 vars if you use them
  const ACCESS_KEY_ID = process.env.AWS_ACCESS_KEY_ID || process.env.B2_KEY_ID;
  const SECRET_ACCESS_KEY =
    process.env.AWS_SECRET_ACCESS_KEY || process.env.B2_APP_KEY;
  const REGION = process.env.AWS_REGION || process.env.B2_REGION || "us-east-1";

  const raw = await readStdin();
  let evt = {};
  try {
    evt = JSON.parse(raw);
  } catch {}

  // ✅ tusd hook payload: metadata lives under Event.Upload.MetaData
  const upload = evt?.Event?.Upload;
  const meta = upload?.MetaData || {};
  const storage = upload?.Storage || {};

  const uploadId = upload?.ID || process.env.TUS_ID;

  console.error("META KEYS:", Object.keys(meta));
  console.error("META RAW:", meta);

  const orderId = safe(meta.orderId);
  const itemId = safe(meta.itemId);
  const { productType, designUid } = describeProduct(meta);
  const filename = ensureZip(
    safe(meta.filename || meta.name || `${uploadId}.zip`),
  );

  if (!BUCKET || !ENDPOINT || !ACCESS_KEY_ID || !SECRET_ACCESS_KEY) {
    console.error("Missing S3/B2 env vars", {
      BUCKET: !!BUCKET,
      ENDPOINT: !!ENDPOINT,
      ACCESS_KEY_ID: !!ACCESS_KEY_ID,
      SECRET_ACCESS_KEY: !!SECRET_ACCESS_KEY,
    });
    process.stdout.write("{}");
    return;
  }

  if (!uploadId || !orderId || !itemId) {
    console.error("Missing required metadata", { uploadId, orderId, itemId });
    process.stdout.write("{}");
    return;
  }

  // ✅ Use tusd-provided storage key if available (more robust than hardcoding uploads/)
  const bucket = storage?.Bucket || BUCKET;
  const sourceKey = storage?.Key || `uploads/${uploadId}`;
  const destKey = `orders/${orderId}/${itemId}/${filename}`;

  const s3 = new S3Client({
    region: REGION,
    endpoint: ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
    },
  });

  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: sourceKey }));

    // MetadataDirective COPY keeps the source object's user metadata, which
    // tusd's s3store writes from the upload's tus metadata at creation
    // (non-ASCII replaced with "?") — so productType, frameUid/bookUid,
    // orderId and itemId all stay on the stored object, and whoever picks
    // the zip up from B2 can tell a frame from a book without asking Django.
    await s3.send(
      new CopyObjectCommand({
        Bucket: bucket,
        CopySource: `/${bucket}/${sourceKey}`,
        Key: destKey,
        ContentType: "application/zip",
        ContentDisposition: `attachment; filename="${filename}"`,
        MetadataDirective: "COPY",
      }),
    );

    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: sourceKey }));

    console.error("Moved upload", {
      sourceKey,
      destKey,
      productType,
      designUid,
    });
  } catch (e) {
    console.error("post-finish move failed", e);
  }

  process.stdout.write("{}");
}

main().catch((e) => {
  console.error("post-finish fatal", e);
  process.stdout.write("{}");
});
