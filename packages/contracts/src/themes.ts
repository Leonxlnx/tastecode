import { z } from 'zod'

/**
 * Custom themes: files in the `themes` folder of the app's data folder, read and checked by the
 * server (docs/THEMES.md says how one is written) and drawn by the interface. What a theme holds
 * here has been checked: a value that was wrong in the file is left out and named in `problems`.
 */
export const THEME_LOOKS = ['dark', 'light'] as const
export const ThemeLookSchema = z.enum(THEME_LOOKS)
export type ThemeLook = z.infer<typeof ThemeLookSchema>

/** The app's own look. It is no file: choosing it leaves every colour as the app ships it. */
export const BUILT_IN_THEME_ID = 'syntax'

/** The file or folder name of a theme: small letters, digits and single dashes. */
export const ThemeIdSchema = z
  .string()
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'small letters, digits and dashes, such as "tokyo-rain"')

/** Sizes a theme may have; the server checks them before it reads a file. */
export const THEME_LIMITS = {
  themes: 200,
  fileBytes: 64 * 1024,
  programBytes: 32 * 1024,
  pictureBytes: 12 * 1024 * 1024,
  pictures: 8,
  sliders: 8,
} as const

export const ThemeProblemSchema = z.object({
  /** The file in the theme's folder, such as `theme.json` or `rain.glsl`. */
  file: z.string().max(200),
  /** The value in it, as a path: `dark.text`, `colors.card`, or a line of a program. */
  key: z.string().max(160).optional(),
  reason: z.string().max(600),
  /** `error`: the value was left out. `corrected`: it was moved until text on it reads. */
  kind: z.enum(['error', 'corrected']),
})
export type ThemeProblem = z.infer<typeof ThemeProblemSchema>

/** A number a wallpaper program exposes. */
export const ThemeSliderSchema = z.object({
  name: z.string().max(24),
  label: z.string().max(40),
  min: z.number(),
  max: z.number(),
  step: z.number().positive(),
  value: z.number(),
})
export type ThemeSlider = z.infer<typeof ThemeSliderSchema>

const FileNameSchema = z.string().min(1).max(100)

export const ThemeWallpaperSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('program'),
    /** The program's name in the theme's `programs`. */
    program: FileNameSchema,
    /** A picture the program may read. */
    picture: FileNameSchema.optional(),
    /** The colour that stands in while nothing is drawn, and for good once the program is stopped. */
    still: z.string().max(40),
    /** 0-100: how much of the page's own colour lies over it on the side the text is on. */
    shade: z.number().min(0).max(100),
    /** `false`: on New chat the chats' bands stand in its place, and it waits behind the list. */
    leads: z.boolean().optional(),
    sliders: z.array(ThemeSliderSchema).max(THEME_LIMITS.sliders),
  }),
  z.object({
    kind: z.literal('picture'),
    picture: FileNameSchema,
    still: z.string().max(40),
    shade: z.number().min(0).max(100),
    leads: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('colour'), still: z.string().max(40) }),
])
export type ThemeWallpaper = z.infer<typeof ThemeWallpaperSchema>

/** One look of a theme: its few chosen values, and what it sets by name over the derived ones. */
export const ThemeSideSchema = z.object({
  base: z.string().max(40),
  text: z.string().max(40),
  accent: z.string().max(40),
  colours: z.record(z.string().max(40), z.string().max(40)),
  wallpaper: ThemeWallpaperSchema.optional(),
})
export type ThemeSide = z.infer<typeof ThemeSideSchema>

export const ThemePictureSchema = z.object({
  name: FileNameSchema,
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  bytes: z.number().int().nonnegative(),
  /** Changes when the picture does, whatever else in the theme stays. */
  version: z.string().max(64),
})
export type ThemePicture = z.infer<typeof ThemePictureSchema>

export const ThemeSchema = z.object({
  id: ThemeIdSchema,
  name: z.string().max(60),
  /** Changes whenever anything of the theme does. */
  version: z.string().max(64),
  /** The looks it has; none while its file cannot be read at all. */
  sides: z.object({ dark: ThemeSideSchema.optional(), light: ThemeSideSchema.optional() }),
  fonts: z.object({
    interface: z.string().max(64).optional(),
    code: z.string().max(64).optional(),
  }),
  /** Corner size against the app's own: 1 as it is, 0 square, 2 twice as round. */
  corners: z.number().min(0).max(2).optional(),
  /** Size of the cells the bands of New chat are drawn in, against the app's own. */
  grain: z.number().min(0.5).max(3).optional(),
  /** The wallpaper programs its looks name, by file name. */
  programs: z.record(FileNameSchema, z.string().max(THEME_LIMITS.programBytes)),
  pictures: z.array(ThemePictureSchema).max(THEME_LIMITS.pictures),
  problems: z.array(ThemeProblemSchema).max(100),
  /** The theme's file as it is on disk, for an editor. */
  source: z.string().max(THEME_LIMITS.fileBytes),
  /** Where that file is in the themes folder, `tokyo-rain/theme.json`; the app's own have none. */
  path: z.string().max(400).optional(),
})
export type Theme = z.infer<typeof ThemeSchema>

/** What is chosen: which look the app follows, and the theme each look uses. */
export const ThemeSelectionSchema = z.object({
  follow: z.enum(['system', 'light', 'dark']),
  dark: ThemeIdSchema,
  light: ThemeIdSchema,
})
export type ThemeSelection = z.infer<typeof ThemeSelectionSchema>

export const themeMethods = {
  /** Every theme in the themes folder, and where that folder is. */
  'themes.list': {
    params: z.object({}),
    result: z.object({ themes: z.array(ThemeSchema), folder: z.string() }),
  },
  /**
   * Write a theme. `theme` is what its file holds (docs/THEMES.md); it is checked and written as
   * it is, and the answer says every problem it has. Without `id` one is made from its name.
   * An existing theme is written over only with `replace`.
   */
  'themes.save': {
    params: z.object({
      id: ThemeIdSchema.optional(),
      theme: z.record(z.string(), z.unknown()),
      /** The wallpaper program, written beside the file. */
      program: z.string().max(THEME_LIMITS.programBytes).optional(),
      /** The same by file name, for a theme that names one for each look. */
      programs: z.record(FileNameSchema, z.string().max(THEME_LIMITS.programBytes)).optional(),
      /** Pictures written beside the file, base64. */
      pictures: z
        .array(z.object({ name: FileNameSchema, data: z.string().max(17_000_000) }))
        .max(THEME_LIMITS.pictures)
        .optional(),
      replace: z.boolean().optional(),
    }),
    result: z.object({ theme: ThemeSchema }),
  },
  /** A copy of a theme with its program and pictures; of the app's own look too. */
  'themes.duplicate': {
    params: z.object({ id: ThemeIdSchema, name: z.string().trim().min(1).max(60) }),
    result: z.object({ theme: ThemeSchema }),
  },
  'themes.delete': {
    params: z.object({ id: ThemeIdSchema }),
    result: z.object({}),
  },
  /** One of a theme's own pictures, base64. Only a file the theme's folder holds is read. */
  'themes.picture': {
    params: z.object({ id: ThemeIdSchema, name: FileNameSchema }),
    result: z.object({ mimeType: z.string(), data: z.string() }),
  },
} as const

export const themeChannels = {
  /** Themes were written, edited or removed, in the app or in any editor. */
  'themes.changed': z.object({
    changed: z.array(ThemeSchema),
    removed: z.array(ThemeIdSchema),
  }),
} as const
