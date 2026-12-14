# Photographs

On quiet pages, check aligned 1440 × 900 screens, including the last partial screen. At least three in four show the section’s subject. A product window in HTML, a photograph from the ladder, a drawing, a figure from supplied numbers, a map, a document or a named logo can carry the point. Use another view for another claim. Decorative shapes, icon tiles and unrelated photographs add no evidence.

**In Syntax there is no picture library.** This skill ships without the upstream photo library and
without sample pictures, and `scripts/photos.mjs` is switched off: nothing is dealt, searched,
fetched or filled from stock. The pictures come from the brief and the user's own files. In a Design
mode run, they can also come from Syntax's Asset phase, which records where each file came from.

## Choose the picture

1. **The client's own pictures.** Start with the photographs, art, screenshots or renders supplied with the brief.
2. **A built picture of the thing itself.** Show the product UI in HTML, draw the product, its output or its world in one style, or build a chart or scale from the data. Start here for a game without art files, an unphotographed product or a software claim. Read `subskills/illustrate/SKILL.md` for a drawing and `subskills/data-picture/SKILL.md` for figures. Finish whatever you build to `craft.md` and compare it with its pair in `assets/craft/pairs/`: an idea drawn in flat shapes at a third of its frame is not yet a picture.
3. **A photograph whose subject fits,** from the user's own files, never from stock. A stand-in can show a landscape, street, material, hands at work or a room of the right kind. A room needs the whole room or the building. A detail belongs beside a whole view. Never another maker's product, carrots for breakfast, a pillow for a room or mood beside prices. If no frame shows the claim, build its picture or leave it in type.

For photographs, write `data-source` and `data-subject` on the image. For a drawing of an attachment and its companion screen, put `data-subject` on the bought part, so the phone crop checks that part. Sources include `client`, `commissioned`, `phone`, `supplier`, `illustration` or `stand-in`. Keep one drawing style across the page and use real logos.

## Where to find a photograph

In Syntax, from the brief, the user's own files or Syntax's Asset phase only. Look at the actual frame before using it. Do not claim a picture depicts a named client's work when it does not.

For a project case, show the client’s photograph when supplied. Otherwise list the photograph the case needs in the report. A plan can explain the change beside that picture. List the client shots needed to replace stand-ins. Where no photograph of the right kind exists yet, the frame holds a drawn stand-in: its subject in two inks of the page, in the photograph's proportion; the file it stands in for is named in the build report, never on the page (`assets/craft/pairs/photo-stand-in.html`). Never a grey box. For a guesthouse ask for each whole room from the door, the building, the breakfast as served and a daylight detail. For a workshop ask for the bench, a hand using the tool and the finished piece.

## A product without photographs (PH-04)

Draw the product from its known shape, controls and output, with one light, three tones a part and a contact shadow (`craft.md`, Drawn objects). A dimension view can show fit. For variants, tie each swatch to its matching picture and price. Use a supplied render or the product-render helper when the brief asks for 3D (`effects-objects.md`). A material or workshop photograph can show context. Cropping the badge off someone else's product does not make it the client's. For the shot list, ask for the product whole, its use and the parts named in the copy.

## Against the claim, not the keyword

Each photograph is picked for what its section's heading says, never for a word in it. In testing
the pictures matched their keyword and contradicted the page: five other headphone models (two
with cables) on a wireless page, latte art for "roasted on Tuesdays", 40 people in a "small-class"
studio, pillows and a lamp for "the rooms", a sauna "by the water" with no water, a coffee sack as
a design studio's "work", the same oven twice in a row.

- **The plan writes one line per photograph:** `heading says X, picture shows Y`. Y must show X:
  "Rooms from €95 / the double room with its bed and window" passes; "Rooms from €95 / a pillow"
  fails. Change the picture, never the heading to fit it.
- **A product page:** never another model of the product, never the opposite of a feature (a cable
  on a wireless page, a full-size bike on a folding-bike page), never a colour the brief does not
  sell. Every colour the swatches offer is a picture the swatch shows.
- **Rooms.** Show the whole room or building. A detail belongs beside the whole. For work, show the client's finished work. For a workshop, show the process. For a menu, show the named dish as served.
- **Products.** Match each product in the copy notes to a supplied or built picture. Keep the name in the alt or `data-subject` when it describes the picture.
- **Missing files.** A room can have its bed, view, size and price in a list. A studio can show a dimensioned plan. A game can use a scene built from the brief. Record any client file still due (`sections-library.md`, client-slots).

## Place them

- Give each photograph a job. Show the whole, then the construction detail at a different scale. For six or more photographs read `subskills/image-direction/SKILL.md`.
- Line the main frame up with the wrap or take it full bleed as the section ground. Try an overlap within the picture area or one shaped mask per page when it follows the subject. Keep one light and grade across the set. When photo-set finds mixed looks, compare the whole set using tools/grade.mjs and check the result again. Use the PLAN's corner treatment.
- **Rooms** show the whole room or building, with a detail only beside a whole view. A menu or price list can stand on type.
- **Words on a photograph** can sit on a calm part on every page kind. Check text contrast at desktop, tablet and phone crops. When the subject moves under the words, change the crop, use a solid panel or move the words onto the page ground. The place hero’s foot form allows a bottom scrim up to 35% on the lowest 40% of the picture. Keep other crops clear.
- Give a full-bleed photograph carrying words a phone crop in `<picture>`. Check that the visitor can still recognise the subject at 390.
- Keep a cut-out of the client's own product on one ground. A supplier image belongs with the item actually sold.

## Show them

- Ship each picture at the widths it is shown: a 1200 for a row picture, the hero up to 1920 (and its 2x where the
  client's file has the pixels), WebP where possible; a hero within 400 KB, any other picture within 250 KB, the page's
  pictures together under 2,400 KiB at 1440, the figure `perf.mjs` FAILs above.
- A hero: `sizes="100vw"` (Recipe 3's top photograph is full width; never a vh term, which sends a tablet
  and a 3x phone to the largest file), `fetchpriority="high"`, eager, and a 780x975 (4:5) crop for the phone in a `<picture>`
  `<source media="(max-width: 639px)">` (subject inside the middle 342 px). Both carry `data-phone-fill`: keep it,
  so a place hero's photograph grows on a phone into what its words leave (`layout-v4.md`, the place hero). A hero
  photograph of your own gets it only when its phone source covers 4:5 at 390 (else it stays 4:3: shown taller, a 4:3
  file is blown up and FAILs `photo-upscale`).
  At phone widths, `photo-crop` warns when an image with `object-fit: cover` shows less than 60% of
  its source area. Check that the subject still reads in the crop. Adjust the frame or give the
  image a phone-specific source if needed.
  The checks render at 1x, so at phone widths `photo-sharp` warns when the largest file a picture offers (its `srcset`,
  or the phone's `<picture>` source) gives under 2 file pixels per CSS pixel: a 3x phone shows it soft. Offer a file
  twice the shown width.
  Every other picture is `loading="lazy"` and `decoding="async"`, `width` and `height` set, `sizes` set to the shown
  width.
- A photograph in a menu or tab panel drops `loading="lazy"`. Set `object-position` to keep the subject in the phone crop.
- **Show the complete photograph.** A dealt hero fade may include its picture, and one dealt section fade may include its whole composition. Keep individual photos free of masks, zoom, blur and travel. Shoot 1440,
  1024, 768 and 390 and look for any empty frame (a grey, blank or half-loaded frame counts): an empty ground is a fault.
- Keep decorative halftone, dither, duotone, grain, glitch and canvas effects on non-photo grounds. Use a corrective grade only to bring a mismatched photo set to a common light and warmth.
- Keep the linked picture still and change its border or title underline (`motion.md`). Apply the corners from the PLAN.

## Credits and words (PH-38, CO-22)

A work, project, room or product may have one `.fact-line` beside or below its picture: name, place, size, year or price, up to 60 characters. Use supplied project facts. With unnamed work, caption the kind of work and list every stand-in and section first under “Client must supply”. Leave out captions that explain, apologise or label the picture (“illustration”). See house rule 1 in `copy.md`.

**Credits** go in one footer line linking to the credits list, for any picture the user supplies whose licence asks
for a credit: the sources used, never the photographers, at most 110 characters; the list goes on its own page
(`credits.html` in the site's legal-page shell). The list gives each photographer, licence and source page, `adapted`
after any frame cropped beyond its frame. Every word on a page is live text, never baked into an image.

## Never

- Never pass off another business's room, work or product as the client's. Faces in stock cannot stand for the client's team or guests. Keep the region and street true to the brief.
- Skip a stock detail chosen only for mood. Plain materials, a street or a landscape can show a specific claim. Leave gradients, grain and shaders off the photograph.
- A picture from a stock collection, an image library or a template as content, a stand-in or a placeholder.

When a physical product lacks a photograph, draw the object itself in the hero before showing its companion app, to `craft.md` (`assets/craft/pairs/camera.html`): at least 60% of its frame, lit, on a surface. At 390×844 check that the actual item and its connection remain visible.
