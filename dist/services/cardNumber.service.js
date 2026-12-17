"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatCardNumber = exports.CARD_NUMBER_MAX = void 0;
exports.cardNumberFor = cardNumberFor;
exports.cardNumberOnCard = cardNumberOnCard;
const crypto_1 = require("crypto");
const CardNumber_1 = require("../models/CardNumber");
const invitation_util_1 = require("../utils/invitation.util");
const rotaryCard_1 = require("./cardTemplates/rotaryCard");
exports.CARD_NUMBER_MAX = 99999;
const formatCardNumber = (n) => `E${String(n).padStart(5, '0')}`;
exports.formatCardNumber = formatCardNumber;
/**
 * The number of one pass (E00001 to E99999): picked at random the first time, the same every time after, so a resent or downloaded
 * card matches the first one. A new QR code is a new pass and gets a new number.
 */
async function cardNumberFor(eventId, token, pick = () => (0, crypto_1.randomInt)(1, exports.CARD_NUMBER_MAX + 1)) {
    const tokenHash = (0, invitation_util_1.hashToken)(token);
    for (let attempt = 0; attempt < 50; attempt++) {
        const found = await CardNumber_1.CardNumber.findOne({ tokenHash }).lean();
        if (found)
            return found.number;
        try {
            return (await CardNumber_1.CardNumber.create({ eventId: eventId, tokenHash, number: (0, exports.formatCardNumber)(pick()) })).number;
        }
        catch (e) {
            // the number is taken, or this pass was numbered by a request running beside this one: look again
            if (e?.code !== 11000)
                throw e;
        }
    }
    throw new Error('No free card number is left for this event');
}
/** The number to print on a card of `design` for the pass `token`; nothing for designs that carry none, or before there is a pass. */
async function cardNumberOnCard(design, eventId, token) {
    return design === rotaryCard_1.ROTARY_DESIGN && token ? cardNumberFor(eventId, token) : undefined;
}
