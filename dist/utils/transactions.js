"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.supportsTransactions = supportsTransactions;
exports.allOrNothing = allOrNothing;
const mongoose_1 = __importDefault(require("mongoose"));
let support;
/** Transactions need a replica set or a sharded cluster (Atlas always is one); a standalone database rejects them. Asked once per process. */
function supportsTransactions() {
    support ??= (async () => {
        try {
            const hello = await mongoose_1.default.connection.db.admin().command({ hello: 1 });
            return !!(hello.setName || hello.msg === 'isdbgrid');
        }
        catch {
            support = undefined; // could not ask: ask again next time rather than work without transactions from now on
            return false;
        }
    })();
    return support;
}
/**
 * Runs `work` so that everything it writes is kept, or nothing is, even if the server stops half way. Every read and write inside must be
 * given the `session`. `work` may run more than once (the database asks for that when two transactions touch the same record), so it must
 * not send messages or change anything outside the database.
 */
async function allOrNothing(work) {
    if (!(await supportsTransactions()))
        return work(undefined);
    let result;
    await mongoose_1.default.connection.transaction(async (session) => { result = await work(session); });
    return result;
}
