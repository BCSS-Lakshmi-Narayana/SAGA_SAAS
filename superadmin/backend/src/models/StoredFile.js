const mongoose = require('mongoose');

/**
 * Where an uploaded file actually ended up.
 *
 * Every upload in the platform is stored against a public path like
 * `/uploads/influencer-docs/1786…-pan.jpg`, and that path is what gets written
 * into campaigns, documents and chat messages. Those references are spread across
 * several collections and rendered straight into the UI, so rewriting them when a
 * module moves to S3 would mean a migration per collection and a broken link for
 * anything missed.
 *
 * Instead the path stays exactly as it was and this collection records where the
 * bytes went. A request for a file that is no longer on disk is answered with a
 * signed link to the bucket. Nothing upstream has to know which module uses S3,
 * and files uploaded before the switch keep working untouched.
 *
 * Bucket, key, region and endpoint are recorded per file for the same reason they
 * are recorded per backup: settings describe where the NEXT upload goes, so an
 * existing file has to carry its own address or it becomes unreachable the moment
 * the platform is pointed somewhere else.
 */
const storedFileSchema = new mongoose.Schema(
  {
    // The public path as stored by whatever uploaded it. Unique: one path, one
    // file, and re-uploading the same name replaces the record.
    url: { type: String, required: true, unique: true, index: true },
    module_key: { type: String, required: true, index: true },

    bucket: { type: String, required: true },
    key: { type: String, required: true },
    region: { type: String, default: '' },
    endpoint: { type: String, default: '' },

    // Kept for the redirect's content headers and for sizing reports later.
    content_type: { type: String, default: '' },
    size: { type: Number, default: 0 },
    original_name: { type: String, default: '' },

    // False when the local copy was deliberately kept ("copy, don't move"), which
    // means disk still answers and the bucket is a second copy.
    local_removed: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'stored_files' }
);

module.exports = mongoose.model('StoredFile', storedFileSchema);
