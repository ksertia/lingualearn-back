const { z } = require('zod');

const updateProfileSchema = z.object({
    firstName: z.string().min(1, 'First name cannot be empty').max(100).optional(),
    lastName: z.string().min(1, 'Last name cannot be empty').max(100).optional(),
    email: z.string().email('Invalid email address').optional(),
    phone: z.string()
        .optional()
        .refine(val => !val || /^\+?[0-9]{8,15}$/.test(val.replace(/[\s\-]/g, '')), 'Invalid phone number format'),
    username: z.string()
        .min(3, 'Username must be at least 3 characters')
        .max(50, 'Username too long')
        .regex(/^[a-zA-Z0-9_.]+$/, 'Username can only contain letters, numbers, dots and underscores')
        .optional(),
}).refine(data => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
});

module.exports = { updateProfileSchema };
