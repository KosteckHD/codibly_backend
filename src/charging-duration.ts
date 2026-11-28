import { z } from 'zod';

export const chargingDuration = z.number().int().min(1).max(6);
