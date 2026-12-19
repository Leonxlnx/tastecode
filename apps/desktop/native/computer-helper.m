// The macOS helper behind computer use (apps/server/src/computer-use/mac-driver.ts). It
// answers one JSON request per line on stdin with one JSON line on stdout, as the Windows
// helper does, and reads the screen with ScreenCaptureKit and sends input with CGEvent, the
// path a person's mouse and keyboard take. The app needs two macOS permissions for it: Screen
// Recording for pictures and Accessibility for input; macOS asks the person for each, naming
// the app, the first time the helper needs it.
//
// Requests: {"id":n,"op":"screen"} | {"id":n,"op":"screenshot","width":w,"height":h,"label":"..."}
//   | {"id":n,"op":"click","x":x,"y":y,"button":"left","count":1}
//   | {"id":n,"op":"type","text":"..."} | {"id":n,"op":"key","modifiers":["meta"],"key":"c"}
//   | {"id":n,"op":"scroll","x":x,"y":y,"dx":0,"dy":3}
// Every request but "screen" carries "protect":[pid,...], the app's own processes. Their
// windows are left out of every picture and covered with a plain box and the label; input aimed
// at one of them (under the point, or with the keyboard focus) is refused with "OWN_WINDOW" and
// nothing is sent. Without the list no input goes and no picture is taken.
// Answers: {"id":n,"ok":true,...} or {"id":n,"ok":false,"error":"..."}; first {"ready":true}.
// Errors the server words for the agent: OWN_WINDOW, LOCKED, NO_INPUT_ACCESS, NO_SCREEN_ACCESS.
// Coordinates are physical pixels of the main display; the helper converts them to points.
// Nothing is sent or read while the screen is locked: typed text would reach the password field.
// This file answers requests and reads the screen; computer-input.m sends the input.

#import <CoreText/CoreText.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

#import "computer-helper.h"

NSArray<NSNumber *> *protectedPids;

void fail(NSString *message) {
  @throw [NSException exceptionWithName:@"HelperError" reason:message userInfo:nil];
}

BOOL isProtectedPid(pid_t pid) {
  for (NSNumber *one in protectedPids)
    if (one.intValue == pid) return YES;
  return NO;
}

void requireProtect(NSString *what) {
  if (protectedPids.count == 0)
    fail([NSString stringWithFormat:@"The app's own windows are not known, so no %@.", what]);
}

// Locked, or another user's session in front: nothing may be read or sent.
static void requireUnlocked(void) {
  NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
  if (!session || [session[@"CGSSessionScreenIsLocked"] boolValue] ||
      ![session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue])
    fail(@"LOCKED");
}

static void requireScreenAccess(void) {
  static BOOL asked;
  if (CGPreflightScreenCaptureAccess()) return;
  if (!asked) {
    asked = YES;
    CGRequestScreenCaptureAccess();
  }
  fail(@"NO_SCREEN_ACCESS");
}

Display mainDisplay(void) {
  CGDirectDisplayID display = CGMainDisplayID();
  CGRect bounds = CGDisplayBounds(display);
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
  size_t width = mode ? CGDisplayModeGetPixelWidth(mode) : (size_t)bounds.size.width;
  size_t height = mode ? CGDisplayModeGetPixelHeight(mode) : (size_t)bounds.size.height;
  if (mode) CGDisplayModeRelease(mode);
  if (width == 0 || height == 0 || bounds.size.width <= 0 || bounds.size.height <= 0)
    fail(@"macOS reported no screen.");
  return (Display){bounds, width, height};
}

NSArray<NSDictionary *> *windowsOnScreen(void) {
  CFArrayRef list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!list) fail(@"The windows on the screen could not be listed, so nothing was done.");
  return CFBridgingRelease(list);
}

CGRect windowBounds(NSDictionary *window) {
  CGRect bounds = CGRectNull;
  NSDictionary *value = window[(__bridge NSString *)kCGWindowBounds];
  if (!value || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)value, &bounds))
    fail(@"The place of a window could not be read, so nothing was done.");
  return bounds;
}

BOOL ownedByApp(NSDictionary *window) {
  return isProtectedPid([window[(__bridge NSString *)kCGWindowOwnerPID] intValue]);
}

// The pill: over every app, left out of captures and click-through. Its clicks reach the app
// under it, and pictures leave it out, so it is neither covered nor a refusal.
BOOL isPill(NSDictionary *window) {
  return [window[(__bridge NSString *)kCGWindowSharingState] intValue] == kCGWindowSharingNone &&
         [window[(__bridge NSString *)kCGWindowLayer] intValue] >=
             CGWindowLevelForKey(kCGScreenSaverWindowLevelKey);
}

// The app's own windows on the screen, in points: x, y, width, height each.
static NSArray<NSNumber *> *ownWindows(void) {
  NSMutableArray<NSNumber *> *found = [NSMutableArray array];
  for (NSDictionary *window in windowsOnScreen()) {
    if (!ownedByApp(window) || isPill(window)) continue;
    if ([window[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0) continue;
    CGRect bounds = windowBounds(window);
    [found addObjectsFromArray:@[ @(bounds.origin.x), @(bounds.origin.y), @(bounds.size.width),
                                  @(bounds.size.height) ]];
  }
  return found;
}

// Which parts of a picture (width x height) of the display to cover: each of the app's windows
// whole, clipped to the display and rounded outwards so no pixel is left. rects: points, four
// numbers a window. Answer: picture rectangles, top-left origin.
static NSArray<NSValue *> *coverPlan(Display display, size_t width, size_t height,
                                     NSArray<NSNumber *> *rects) {
  NSMutableArray<NSValue *> *plan = [NSMutableArray array];
  CGRect screen = display.bounds;
  for (NSUInteger i = 0; i + 3 < rects.count; i += 4) {
    CGRect window = CGRectMake(rects[i].doubleValue, rects[i + 1].doubleValue,
                               rects[i + 2].doubleValue, rects[i + 3].doubleValue);
    CGRect part = CGRectIntersection(window, screen);
    if (CGRectIsNull(part) || part.size.width <= 0 || part.size.height <= 0) continue;
    double sx = width / screen.size.width, sy = height / screen.size.height;
    double x0 = floor((part.origin.x - screen.origin.x) * sx);
    double y0 = floor((part.origin.y - screen.origin.y) * sy);
    double x1 = MIN((double)width, ceil((CGRectGetMaxX(part) - screen.origin.x) * sx));
    double y1 = MIN((double)height, ceil((CGRectGetMaxY(part) - screen.origin.y) * sy));
    if (x1 > x0 && y1 > y0) [plan addObject:[NSValue valueWithRect:NSMakeRect(x0, y0, x1 - x0, y1 - y0)]];
  }
  return plan;
}

static CGImageRef capture(size_t width, size_t height) API_AVAILABLE(macos(14.0)) {
  __block SCShareableContent *content = nil;
  __block NSError *error = nil;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [SCShareableContent
      getShareableContentExcludingDesktopWindows:NO
                             onScreenWindowsOnly:YES
                               completionHandler:^(SCShareableContent *found, NSError *problem) {
                                 content = found;
                                 error = problem;
                                 dispatch_semaphore_signal(done);
                               }];
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)))
    fail(@"The screen could not be read in time.");
  if (!content) fail(@"The screen could not be read.");
  SCDisplay *display = nil;
  for (SCDisplay *one in content.displays)
    if (one.displayID == CGMainDisplayID()) display = one;
  if (!display) fail(@"The main screen could not be found.");
  // The app's own windows are left out of the picture as well as covered.
  NSMutableArray<SCWindow *> *hidden = [NSMutableArray array];
  for (SCWindow *window in content.windows)
    if (isProtectedPid(window.owningApplication.processID)) [hidden addObject:window];
  SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:hidden];
  SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];
  config.width = width;
  config.height = height;
  config.showsCursor = NO;
  __block CGImageRef image = NULL;
  [SCScreenshotManager captureImageWithFilter:filter
                                configuration:config
                            completionHandler:^(CGImageRef taken, NSError *problem) {
                              if (taken) image = CGImageRetain(taken);
                              error = problem;
                              dispatch_semaphore_signal(done);
                            }];
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC)))
    fail(@"The screen could not be read in time.");
  if (!image) fail(@"The screen could not be read.");
  return image;
}

static void drawLabel(CGContextRef context, NSString *label, CGRect box) {
  CTFontRef font = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, 11, NULL);
  CGColorRef ink = CGColorCreateSRGB(200 / 255.0, 200 / 255.0, 200 / 255.0, 1);
  NSDictionary *attributes = @{
    (__bridge NSString *)kCTFontAttributeName : (__bridge id)font,
    (__bridge NSString *)kCTForegroundColorAttributeName : (__bridge id)ink,
  };
  NSAttributedString *text = [[NSAttributedString alloc] initWithString:label attributes:attributes];
  CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)text);
  CGFloat ascent = 0, descent = 0;
  double width = CTLineGetTypographicBounds(line, &ascent, &descent, NULL);
  CGContextSetTextPosition(context, CGRectGetMidX(box) - width / 2,
                           CGRectGetMidY(box) - (ascent - descent) / 2);
  CTLineDraw(line, context);
  CFRelease(line);
  CGColorRelease(ink);
  CFRelease(font);
}

static NSString *encodePng(CGImageRef image) {
  NSMutableData *data = [NSMutableData data];
  CGImageDestinationRef out =
      CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
  if (!out) fail(@"The picture could not be encoded.");
  CGImageDestinationAddImage(out, image, NULL);
  BOOL ok = CGImageDestinationFinalize(out);
  CFRelease(out);
  if (!ok) fail(@"The picture could not be encoded.");
  return [data base64EncodedStringWithOptions:0];
}

// The previous screenshot's windows and when they were read: a window minimized or moved just
// before this capture is covered at its last place too.
static NSArray<NSNumber *> *previousRects;
static NSDate *previousAt;

static NSDictionary *screenshot(Display display, size_t width, size_t height, NSString *label) {
  if (@available(macOS 14.0, *)) {
  } else {
    fail(@"Computer use needs macOS 14 or later.");
  }
  // The list is read before and after the capture; when they differ a window moved meanwhile,
  // and the capture is taken again (three tries in all), then it fails.
  NSArray<NSNumber *> *before = ownWindows();
  NSMutableArray<NSNumber *> *rects = [before mutableCopy];
  CGImageRef image = NULL;
  for (int attempt = 0;; attempt++) {
    if (@available(macOS 14.0, *)) image = capture(width, height);
    NSArray<NSNumber *> *after = ownWindows();
    if ([before isEqualToArray:after]) break;
    [rects addObjectsFromArray:after];
    CGImageRelease(image);
    image = NULL;
    if (attempt == 2) fail(@"The app's windows kept moving, so no screenshot was taken. Try again.");
    before = after;
  }
  if (previousAt && -previousAt.timeIntervalSinceNow < 1 && previousRects)
    [rects addObjectsFromArray:previousRects];
  previousRects = before;
  previousAt = [NSDate date];

  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef context = CGBitmapContextCreate(NULL, width, height, 8, 0, space,
                                               (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
  CGColorSpaceRelease(space);
  if (!context) {
    CGImageRelease(image);
    fail(@"The picture could not be made.");
  }
  CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
  CGImageRelease(image);
  // Core Graphics counts from the bottom; the plan from the top.
  CGContextSetRGBFillColor(context, 40 / 255.0, 40 / 255.0, 40 / 255.0, 1);
  NSArray<NSValue *> *plan = coverPlan(display, width, height, rects);
  for (NSValue *value in plan) {
    NSRect box = value.rectValue;
    CGContextFillRect(context, CGRectMake(box.origin.x, height - NSMaxY(box), box.size.width,
                                          box.size.height));
  }
  for (NSValue *value in plan) {
    NSRect box = value.rectValue;
    if (label.length == 0 || box.size.width < 60 || box.size.height < 16) continue;
    drawLabel(context, label,
              CGRectMake(box.origin.x, height - NSMaxY(box), box.size.width, box.size.height));
  }
  CGImageRef picture = CGBitmapContextCreateImage(context);
  CGContextRelease(context);
  if (!picture) fail(@"The picture could not be made.");
  NSString *png = encodePng(picture);
  CGImageRelease(picture);
  return @{@"screenWidth" : @(display.width), @"screenHeight" : @(display.height), @"png" : png};
}

static void answer(NSDictionary *value) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  if (!data) data = [@"{\"ok\":false,\"error\":\"The answer could not be written.\"}"
                         dataUsingEncoding:NSUTF8StringEncoding];
  fwrite(data.bytes, 1, data.length, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

long number(NSDictionary *request, NSString *name) {
  id value = request[name];
  if (![value isKindOfClass:[NSNumber class]]) fail([NSString stringWithFormat:@"%@ is missing", name]);
  return [value longValue];
}

NSString *string(NSDictionary *request, NSString *name) {
  id value = request[name];
  return [value isKindOfClass:[NSString class]] ? value : @"";
}

static NSDictionary *handle(NSDictionary *request) {
  NSString *op = string(request, @"op");
  NSMutableArray<NSNumber *> *pids = [NSMutableArray array];
  id protect = request[@"protect"];
  if ([protect isKindOfClass:[NSArray class]])
    for (id pid in protect)
      if ([pid isKindOfClass:[NSNumber class]] && [pid intValue] > 0) [pids addObject:pid];
  protectedPids = pids;
  if ([op isEqualToString:@"screen"]) {
    Display display = mainDisplay();
    return @{@"width" : @(display.width), @"height" : @(display.height)};
  }
  if (![@[ @"screenshot", @"click", @"scroll", @"type", @"key" ] containsObject:op])
    fail(@"unknown request");
  if ([op isEqualToString:@"screenshot"]) {
    requireProtect(@"screenshot was taken");
    Display display = mainDisplay();
    long width = number(request, @"width"), height = number(request, @"height");
    if (width < 1 || height < 1 || width > (long)display.width || height > (long)display.height)
      fail(@"bad picture size");
    requireUnlocked();
    requireScreenAccess();
    return screenshot(display, width, height, string(request, @"label"));
  }
  requireProtect(@"input was sent");
  requireUnlocked();
  requireInputAccess();
  input(op, request);
  return @{};
}

int main(void) {
  @autoreleasepool {
    answer(@{@"ready" : @YES});
    char *line = NULL;
    size_t capacity = 0;
    while (getline(&line, &capacity, stdin) > 0) {
      @autoreleasepool {
        id requestId = @0;
        NSDictionary *reply;
        @try {
          NSData *data = [NSData dataWithBytes:line length:strlen(line)];
          id request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
          if (![request isKindOfClass:[NSDictionary class]]) fail(@"unknown request");
          if ([request[@"id"] isKindOfClass:[NSNumber class]]) requestId = request[@"id"];
          NSMutableDictionary *result = [handle(request) mutableCopy];
          result[@"id"] = requestId;
          result[@"ok"] = @YES;
          reply = result;
        } @catch (NSException *exception) {
          reply = @{@"id" : requestId, @"ok" : @NO, @"error" : exception.reason ?: @"The action failed."};
        }
        answer(reply);
      }
    }
    free(line);
  }
  return 0;
}
