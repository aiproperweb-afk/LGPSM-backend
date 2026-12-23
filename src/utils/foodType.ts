import { Template } from '../models/Template';
import { ROTARY_DESIGN } from '../services/cardTemplates/rotaryCard';

/** The food of a guest on a card that prints it (the Rotary card): the Excel column "Food", whose cells say Veg, Non-Veg or None */
export type FoodType = 'VEG' | 'NON_VEG' | 'NONE';
export const FOOD_HEADER = 'Food';
export const FOOD_LABEL: Record<FoodType, string> = { VEG: 'Veg', NON_VEG: 'Non-Veg', NONE: 'None' };

/** A heading that means the food column: "Food", "Meal", "Diet", "Food Preference", "Veg / Non-Veg", "Food Type" ... */
export const isFoodHeader = (heading: string): boolean => /\b(food|meal|meals|diet|dietary|veg|vegetarian|nonveg|non-veg|cuisine)\b/i.test(String(heading).replace(/[_/]/g, ' '));

/** What a sheet's cell says, however it is written ("veg", "Non Veg", "non-vegetarian", "green", "red", "none", "white"); null when it says nothing usable */
export function parseFoodType(raw: unknown): FoodType | null {
  const t = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!t) return null;
  if (['veg', 'vegetarian', 'green'].includes(t)) return 'VEG';
  if (['nonveg', 'nonvegetarian', 'nv', 'red', 'meat'].includes(t)) return 'NON_VEG';
  if (['none', 'no', 'na', 'nil', 'white'].includes(t)) return 'NONE';
  return null;
}

/** Events that use the Rotary card ask for each guest's food: the card prints it */
export async function eventPrintsFood(event: any): Promise<boolean> {
  const ref = event?.templateId;
  const id = ref && typeof ref === 'object' && ref._id ? ref._id : ref;
  if (!id) return false;
  if (ref && typeof ref === 'object' && ref.cardDesign) return ref.cardDesign === ROTARY_DESIGN;
  const template: any = await Template.findById(id).select('cardDesign').lean();
  return template?.cardDesign === ROTARY_DESIGN;
}
