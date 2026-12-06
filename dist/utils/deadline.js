"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deadlineLabel = deadlineLabel;
const displayDate_1 = require("./displayDate");
/** "31-12-2026, 4:00 PM" in the platform's time zone: how a payment deadline is written to people */
function deadlineLabel(date) {
    const d = date ? new Date(date) : null;
    if (!d || Number.isNaN(d.getTime()))
        return 'the event ends';
    return (0, displayDate_1.displayDateTime)(d);
}
