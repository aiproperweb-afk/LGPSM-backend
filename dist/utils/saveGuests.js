"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.saveGuests = saveGuests;
const Invitee_1 = require("../models/Invitee");
const BATCH = 500;
/**
 * Saves many changed guests in a few database calls instead of one call each. The same validation, hooks and unique rules as
 * `guest.save()` apply. A guest somebody else changed in the meantime (an RSVP, say) is read again and only this change is put on top.
 */
async function saveGuests(guests) {
    const changed = guests.filter((g) => g.isModified());
    for (let i = 0; i < changed.length; i += BATCH) {
        const batch = changed.slice(i, i + BATCH);
        // bulkSave() itself no longer validates (Mongoose 9), and validating is also what keeps `mobileKey` in step with the phone number
        await Promise.all(batch.map((g) => g.validate()));
        const changes = new Map(batch.map((g) => [String(g._id), Object.fromEntries(g.directModifiedPaths().map((path) => [path, g.get(path)]))]));
        try {
            await Invitee_1.Invitee.bulkSave(batch, { ordered: false });
        }
        catch (err) {
            if (err?.name !== 'MongooseBulkSaveIncompleteError')
                throw err;
            for (let attempt = 1;; attempt++) {
                try {
                    // the ones that were saved already have these values, so nothing is written for them again
                    for (const fresh of await Invitee_1.Invitee.find({ _id: { $in: [...changes.keys()] } })) {
                        fresh.set(changes.get(String(fresh._id)));
                        if (fresh.isModified())
                            await fresh.save();
                    }
                    break;
                }
                catch (e) {
                    if (e?.name !== 'VersionError' || attempt >= 5)
                        throw e;
                }
            }
        }
    }
}
