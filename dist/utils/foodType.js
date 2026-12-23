"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isFoodHeader = exports.FOOD_LABEL = exports.FOOD_HEADER = void 0;
exports.parseFoodType = parseFoodType;
exports.eventPrintsFood = eventPrintsFood;
const Template_1 = require("../models/Template");
const rotaryCard_1 = require("../services/cardTemplates/rotaryCard");
exports.FOOD_HEADER = 'Food';
exports.FOOD_LABEL = { VEG: 'Veg', NON_VEG: 'Non-Veg', NONE: 'None' };
/** A heading that means the food column: "Food", "Meal", "Diet", "Food Preference", "Veg / Non-Veg", "Food Type" ... */
const isFoodHeader = (heading) => /\b(food|meal|meals|diet|dietary|veg|vegetarian|nonveg|non-veg|cuisine)\b/i.test(String(heading).replace(/[_/]/g, ' '));
exports.isFoodHeader = isFoodHeader;
/** What a sheet's cell says, however it is written ("veg", "Non Veg", "non-vegetarian", "green", "red", "none", "white"); null when it says nothing usable */
function parseFoodType(raw) {
    const t = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
    if (!t)
        return null;
    if (['veg', 'vegetarian', 'green'].includes(t))
        return 'VEG';
    if (['nonveg', 'nonvegetarian', 'nv', 'red', 'meat'].includes(t))
        return 'NON_VEG';
    if (['none', 'no', 'na', 'nil', 'white'].includes(t))
        return 'NONE';
    return null;
}
/** Events that use the Rotary card ask for each guest's food: the card prints it */
async function eventPrintsFood(event) {
    const ref = event?.templateId;
    const id = ref && typeof ref === 'object' && ref._id ? ref._id : ref;
    if (!id)
        return false;
    if (ref && typeof ref === 'object' && ref.cardDesign)
        return ref.cardDesign === rotaryCard_1.ROTARY_DESIGN;
    const template = await Template_1.Template.findById(id).select('cardDesign').lean();
    return template?.cardDesign === rotaryCard_1.ROTARY_DESIGN;
}
