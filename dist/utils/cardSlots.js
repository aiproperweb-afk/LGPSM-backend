"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.drawCard = void 0;
const os_1 = __importDefault(require("os"));
const importSlots_1 = require("./importSlots");
/**
 * Cards drawn at the same moment, everywhere in this server: one for each processor, and never all four of the runtime's worker threads, so
 * a send to a thousand guests (or somebody refreshing a card over and over) leaves room for a check-in at the door. The rest wait their turn;
 * a card somebody is looking at goes before the ones being drawn for a large send.
 */
const drawers = Math.min(Math.max(Number(process.env.CARD_DRAWERS) || os_1.default.availableParallelism(), 1), 3);
const slots = (0, importSlots_1.createSlots)(drawers, 60_000);
const drawCard = (draw, forLargeSend = false) => slots.run(forLargeSend ? 2 : 1, draw);
exports.drawCard = drawCard;
