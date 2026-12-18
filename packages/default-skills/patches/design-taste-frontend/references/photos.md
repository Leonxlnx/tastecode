# Photographs

On quiet pages, check aligned 1440 × 900 screens, including the last partial screen. At least three in four show the section’s subject. A product window in HTML, a photograph from the ladder, a drawing on a drawn page, a figure from supplied numbers, a map, a document or a named logo can carry the point. Use another view for another claim. Decorative shapes, icon tiles and unrelated photographs add no evidence.

**In Syntax there is no picture library.** This skill ships without the upstream photo library and
without sample pictures, and `scripts/photos.mjs` is switched off: nothing is dealt, searched,
fetched or filled from stock. The pictures come from the brief and the user's own files. In a Design
mode run, they can also come from Syntax's Asset phase, which records where each file came from.


## Choose the picture

1. **The client's own pictures.** Start with the photographs, art, screenshots or renders supplied with the brief.
2. **A built picture of the thing itself.** Show the product UI in HTML or build a chart or scale from the data; start here for a software claim. A drawn page (a game without art files, a mascot app, an illustrated brand) draws the product, its output or its world in one style; a photographic page never takes a drawing in a photograph's place (house rule 6). Read `subskills/illustrate/SKILL.md` for a drawing and `subskills/data-picture/SKILL.md` for figures. Finish whatever you build to `craft.md` and compare it with its pair in `assets/craft/pairs/`: an idea drawn in flat shapes at a third of its frame is not yet a picture.
3. **A photograph whose subject fits,** from the user's own files, never from stock. A stand-in can show a landscape, street, material, hands at work or a room of the right kind. A room needs the whole room or the building. A detail belongs beside a whole view. Never another maker's product, carrots for breakfast, a pillow for a room or mood beside prices. If no frame shows the claim, build its picture or leave it in type.

For photographs, write `data-source` and `data-subject` on the image. For a picture of an attachment and its companion screen, put `data-subject` on the bought part, so the phone crop checks that part. Sources include `client`, `commissioned`, `phone`, `supplier`, `illustration` or `stand-in`; a picture rendered in code (a 3D still, a product render) takes `data-source="render"`, so the photograph checks leave it out. Keep one picture language across the page (photographs or drawings, never both) and use real logos.

## Where to find a photograph

In Syntax, from the brief, the user's own files or Syntax's Asset phase only. Look at the actual frame before using it. Do not claim a picture depicts a named client's work when it does not.

For a project case, show the client’s photograph when supplied. Otherwise list the photograph the case needs in the report. A plan can explain the change beside that picture. List the client shots needed to replace stand-ins. Where no photograph of the right kind exists yet, build the section type-led or around the product's UI and name the file to shoot in the build report, never on the page. Never a grey box, never a drawing in a photograph's place. For a guesthouse ask for each whole room from the door, the building, the breakfast as served and a daylight detail. For a workshop ask for the bench, a hand using the tool and the finished piece.

## A product without photographs (PH-04)

Show what it does and what it is made of: its UI or output built in HTML, its dimensions and specs as type, a material or workshop photograph. Without the client's photographs, a stand-in photograph of the right kind of product from the user's own files, unbranded (linen bedding for a linen shop), listed under “Client must supply”. A drawing of the product belongs to a drawn page only (an illustrated brand; `craft.md`, Drawn objects), never in a photograph's place. For variants, tie each swatch to its matching picture and price. Use a supplied render or the product-render helper when the brief asks for 3D (`effects-objects.md`). Cropping the badge off someone else's product does not make it the client's. For the shot list, ask for the product whole, its use and the parts named in the copy.

**A shop whose brief gives no photographs of its goods** (a potter's plates, a roaster's bags; a shop with a door and a product page alike) never stands in for them
with generated textures, noise, glaze swatches, gradients or drawn squares: a grid of those reads as placeholder
swatches, not products. Do one of these:

1. **Photographs of the same kind of goods as marked stand-ins**: plain stoneware plates for a potter, from the user's own
   files, unbranded, each
   looked at full size, `data-source="stand-in"` on the image, credited in the one footer line, and each listed under
   "Client must supply" with the photograph of the client's own piece to shoot in its place. On a tech or software
page they carry sections, never the hero. On a shop's or a physical product's page the hero shows the product (the
gate's `product-shown`): pass them as `--has photo,pictures:<n>` and the plan deals the hero with them, one marked
stand-in of the same kind of goods at 60% of its frame or more; the other sections and scenes still plan as if none
were in hand. They count as the page's photographs: the plan deals a photograph idea for the hero and never the 3D
product turn or a drawing of the same goods beside them (house rule 6, `three.md`). Without them (no `--has photo`)
the plan may deal the 3D product turn as the hero's picture when the brief names a shape the kit renders; then no
photograph of the same goods goes anywhere on the page.
2. **The product's real shape drawn**, only on a page whose picture language is drawings (`craft.md`, Drawn objects),
   never on a page of photographs.
3. **No picture**: the goods as type (name, size, price, glaze in words) in a list, beside one photograph of the
   workshop or the material.

A glaze or colour choice is a small chip next to the photograph of the piece, never the piece's picture. On a page of
photographs the gate WARNs a product grid pictured by gradients, svg textures, noise or a canvas [product-texture], and
FAILs a drawing in lines (seat circles, leader lines, a dot grid) beside the photographs [line-diagram]: one picture
language a page.

Thrown and turned goods (pottery, stoneware, porcelain, turned wood, blown glass) without the client's own photographs are dealt the three kit's thrown piece; photographs then show only use and setting, and only from the user's own files.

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
  sell. Every colour the swatches offer is a picture the swatch shows: one frame the swatch changes, or small pictures side by side; never a full-width picture a colour, stacked down a phone.
- **Rooms.** Show the whole room or building. A detail belongs beside the whole. For work, show the client's finished work. For a workshop, show the process. For a menu, show the named dish as served.
- **Products.** Match each product in the copy notes to a supplied or built picture. Keep the name in the alt or `data-subject` when it describes the picture.
- **Missing files.** A room can have its bed, view, size and price in a list. A studio can show a dimensioned plan. A game can use a scene built from the brief. Record any client file still due (`sections-library.md`, client-slots).

## On the page

- **Named projects.** When the brief names two to four projects, rooms or buildings in one list and the page names
  them, each gets a photograph of its own at one size for all (one row, or one held stage whose steps are the
  projects), its name in the picture's alt and `data-subject`. Each picture shows the whole of it: the building from
  outside or the room as a room, never a wall, a window or a material standing in for it. A project with no photograph
  of its own is listed for the client to shoot, and the page leaves it out rather than show a wall. The gate's
  `named-pictures` FAILs a named project with no picture, or their pictures in more than one size.
- **No subject more than twice on a page,** and no file twice: six glasses of wine are one picture shown six times.
- **One light a page.** The plan deals one band, `plan.json grade { id, light }`, named on its `one light` line:
  daylight or low light, warm or neutral. The user's photographs are brought into that light as one set before they go
  on the page (a white balance and tone correction a printer makes, never a look; `tools/grade.mjs`); the gate's
  `photo-band` FAILs a photograph outside the band.

## Place them

- Give each photograph a job. Show the whole, then the construction detail at a different scale. For six or more photographs read `subskills/image-direction/SKILL.md`.
- Line the main frame up with the wrap or take it full bleed as the section ground. Try an overlap within the picture area; no shaped mask or arched corner (retired: r23's arch on one picture read as random), every photograph square or the one soft radius. Keep one light and grade across the set. When photo-set finds mixed looks, bring the whole set into one light (`tools/grade.mjs`) and check the result again. Use the PLAN's corner treatment.
- **One photograph once.** Every photograph file appears once on the page, in any crop, the footer and an opening's crossing photographs included (`photo-repeat` FAILs a second showing). A close calls back to the hero in words (its line answered) or with the object itself; the hero's photograph returns only as another frame of the same subject the client supplied (r23 Osteria: the stand-in nest in the hero, the close and at the page's foot read as filler).
- **Rooms** show the whole room or building, with a detail only beside a whole view. A menu or price list can stand on type.
- **Words on a photograph** can sit on a calm part on every page kind. Check text contrast at desktop, tablet and phone crops. When the subject moves under the words, change the crop, use a solid panel or move the words onto the page ground. The place hero’s foot form allows a bottom scrim up to 35% on the lowest 40% of the picture. Keep other crops clear. **Calm, in numbers:** under the hero's headline, and under any heading of 48px or more laid on a photograph, the picture (read with the words hidden, any scrim in place) spans under 25 L* from its 5th to its 95th percentile, or changes by under 1.5 L* on average from one pixel to the next: a wall, a sky, a shade, a dark ceiling. A ground that does both, a bright sky beside dark timber, a van under a poster-size line, is busy, and the gate's `hero-busy` FAILs it (r25 Feld: the hero over its facade, 44 L* and 2.7; the statement over the blue van, 34 and 2.7). A scrim counts where it calms the ground under the words below that, measured through it (a scene's copy of the words hidden too); a scene's shade that leaves it busy does not.
- Give a full-bleed photograph carrying words a phone crop in `<picture>`. Check that the visitor can still recognise the subject at 390.
- Keep a cut-out of the client's own product on one ground. A supplier image belongs with the item actually sold.

## Show them

- **At a sensible size.** A picture sits in the grid in a frame at a steady ratio: `<figure data-ratio="4:5">` (people, plates, objects), `"3:2"` (rooms, work, places) or `"16:9"` (a wide view, a film), the picture covering it (system.css). Edge to edge only in a section the plan marks `data-bleed`: the hero and at most one more. Two pictures side by side share one ratio. The gate WARNs `picture-bleed` when more than two sections after the hero show a picture over 90% of the screen's width and 70% of its height.
- **Each in its own place.** Two photographs of two sections keep the sections' air between them: never flush, never one pulled over the other by a negative margin or a bleed into its neighbour (r23 Osteria: the wine photograph's foot ran onto the dining room's, "a picture over another picture"). One picture over another only in a dealt collage, its crossing piece marked `data-overlap`; the gate's `picture-overlap` FAILs the rest.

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
- A photograph in a menu, a tab panel, a carousel or a sideways row keeps `loading="lazy"` in the source like every picture below the fold: the kit's `system.js` turns every lazy picture eager once the page has loaded and the browser is idle, so a row that moves sideways (where the browser's own lazy loading may never fire) has its files before it is reached, and perf still reads the source as lazy. Without `system.js`, load such a row's pictures eagerly with `fetchpriority="low"`. Only a kit scene's own stage pictures load eagerly in the source (the scene's script needs them), and perf counts a copy of one file once. Set `object-position` to keep the subject in the phone crop.
- **Show the complete photograph.** Keep individual photos free of blur and of masks or zooms of your own: the hero's dealt entrance (a settle from 1.06 to 1.08), the quiet picture fade every other photograph takes (14px, 600ms; `motion.md`) and the plan's one dealt picture move or scene that holds it are the only moves a photograph takes. Shoot 1440,
  1024, 768 and 390 and look for any empty frame (a grey, blank or half-loaded frame counts): an empty ground is a fault.
- Keep decorative halftone, dither, duotone, grain, glitch and canvas effects on non-photo grounds. The one exception is a treatment the plan deals as the picture idea (halftone or dither on its cue words: a press, a developer tool; duotone only when the brief asks for it by name), applied to every photograph alike; the deal never gives one to handmade goods or food, whose colours are what is sold. Photographs keep their own colour: the brand colour goes to type, buttons and one ground, never over a photograph, and the plan's grade follows the subject, never the accent (r23 Feld: a cobalt duotone turned a timber and brick practice into blueprints). Use a corrective grade only to bring a mismatched photo set to a common light and warmth (`tools/grade.mjs`).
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

When a physical product lacks a photograph, the hero shows a stand-in photograph of the right kind of product from the user's own files (unbranded, at least 60% of its frame, listed under “Client must supply”) before its companion app; never a drawing of the object on a photographic page (house rule 6; a drawn page draws it to `craft.md`). At 390×844 check that the item and its connection remain visible.
