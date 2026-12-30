import { z } from "zod";

/** A dashboard's name and the sentence under it, however they're set. An empty description clears it. */
export const dashboardTitleSchema = z.string().trim().min(1, "Enter a name.").max(120, "Keep the name under 120 characters.");
export const dashboardDescriptionSchema = z.string().trim().max(300, "Keep the description under 300 characters.");
