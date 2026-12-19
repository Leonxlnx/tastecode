// Pointer and keyboard input for the macOS computer-use helper (see computer-helper.m), sent
// with CGEvent, the path a person's mouse and keyboard take. Every click, wheel notch, typed
// character and key combination is checked against the app's own windows first.

#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

#import "computer-helper.h"

static CGEventSourceRef source;

// Accessibility, which both sending input and reading the focused app need. macOS asks the
// person once per helper; the answer counts from the next request.
void requireInputAccess(void) {
  static BOOL asked;
  if (AXIsProcessTrusted() && CGPreflightPostEventAccess()) return;
  if (!asked) {
    asked = YES;
    NSDictionary *prompt = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES};
    AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)prompt);
  }
  fail(@"NO_INPUT_ACCESS");
}

// The middle of a pixel of the main display, in points.
static CGPoint toPoints(Display display, long x, long y) {
  if (x < 0 || y < 0 || x >= (long)display.width || y >= (long)display.height)
    fail(@"The point is outside the screen.");
  return CGPointMake(
      display.bounds.origin.x + (x + 0.5) * display.bounds.size.width / display.width,
      display.bounds.origin.y + (y + 0.5) * display.bounds.size.height / display.height);
}

static pid_t accessibilityPid(AXUIElementRef element) {
  pid_t pid = 0;
  if (AXUIElementGetPid(element, &pid) != kAXErrorSuccess) return 0;
  return pid;
}

// Refuses a point on one of the app's windows (or its menu bar while it is in front). Asks
// Accessibility which app the point belongs to, as a click would find it, and the window list
// which window is in front there; either one naming the app refuses.
static void guardPoint(CGPoint point) {
  requireProtect(@"input was sent");
  AXUIElementRef system = AXUIElementCreateSystemWide();
  AXUIElementSetMessagingTimeout(system, 1.0);
  AXUIElementRef hit = NULL;
  AXError error = AXUIElementCopyElementAtPosition(system, point.x, point.y, &hit);
  CFRelease(system);
  if (error == kAXErrorSuccess && hit) {
    pid_t pid = accessibilityPid(hit);
    CFRelease(hit);
    if (isProtectedPid(pid)) fail(@"OWN_WINDOW");
  }
  for (NSDictionary *window in windowsOnScreen()) {
    if ([window[(__bridge NSString *)kCGWindowAlpha] doubleValue] <= 0) continue;
    if (!CGRectContainsPoint(windowBounds(window), point)) continue;
    if (ownedByApp(window) && isPill(window)) continue;
    if (ownedByApp(window)) fail(@"OWN_WINDOW");
    return;
  }
}

// Refuses keyboard input while the app is in front. Asks Accessibility which app has the
// keyboard focus, and asks each of the app's own processes that is an app whether it is in
// front: a front app whose accessibility does not answer cannot hide the app that way.
static void guardFocus(void) {
  requireProtect(@"input was sent");
  AXUIElementRef system = AXUIElementCreateSystemWide();
  AXUIElementSetMessagingTimeout(system, 1.0);
  CFTypeRef focused = NULL;
  AXError error = AXUIElementCopyAttributeValue(system, kAXFocusedApplicationAttribute, &focused);
  CFRelease(system);
  if (error == kAXErrorSuccess && focused) {
    pid_t pid = accessibilityPid((AXUIElementRef)focused);
    CFRelease(focused);
    if (isProtectedPid(pid)) fail(@"OWN_WINDOW");
  }
  for (NSNumber *pid in protectedPids) {
    NSRunningApplication *running =
        [NSRunningApplication runningApplicationWithProcessIdentifier:pid.intValue];
    if (!running || running.activationPolicy == NSApplicationActivationPolicyProhibited) continue;
    AXUIElementRef app = AXUIElementCreateApplication(pid.intValue);
    AXUIElementSetMessagingTimeout(app, 1.0);
    CFTypeRef front = NULL;
    error = AXUIElementCopyAttributeValue(app, kAXFrontmostAttribute, &front);
    CFRelease(app);
    if (error != kAXErrorSuccess || !front || CFGetTypeID(front) != CFBooleanGetTypeID()) {
      if (front) CFRelease(front);
      fail(@"Whether the app itself has the keyboard focus could not be checked, so nothing was "
           @"sent. Try again.");
    }
    BOOL inFront = CFBooleanGetValue(front);
    CFRelease(front);
    if (inFront) fail(@"OWN_WINDOW");
  }
}

static void post(CGEventRef event) {
  if (!event) fail(@"macOS did not create the input event.");
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

// Moves the pointer to the point alone first and confirms it arrived, so the press lands where
// the check looked.
static void pointTo(CGPoint point) {
  for (int attempt = 0; attempt < 3; attempt++) {
    post(CGEventCreateMouseEvent(source, kCGEventMouseMoved, point, kCGMouseButtonLeft));
    for (int wait = 0; wait < 10; wait++) {
      usleep(10 * 1000);
      CGEventRef now = CGEventCreate(NULL);
      CGPoint at = CGEventGetLocation(now);
      CFRelease(now);
      if (fabs(at.x - point.x) < 1 && fabs(at.y - point.y) < 1) return;
    }
  }
  fail(@"The pointer did not stay on the point, so no click or scroll was sent. Try again.");
}

static void click(long x, long y, NSString *button, long count) {
  CGEventType down = kCGEventLeftMouseDown, up = kCGEventLeftMouseUp;
  CGMouseButton which = kCGMouseButtonLeft;
  if ([button isEqualToString:@"right"]) {
    down = kCGEventRightMouseDown;
    up = kCGEventRightMouseUp;
    which = kCGMouseButtonRight;
  } else if ([button isEqualToString:@"middle"]) {
    down = kCGEventOtherMouseDown;
    up = kCGEventOtherMouseUp;
    which = kCGMouseButtonCenter;
  }
  CGPoint point = toPoints(mainDisplay(), x, y);
  long presses = MAX(1, MIN(count, 3));
  guardPoint(point);
  pointTo(point);
  for (long i = 1; i <= presses; i++) {
    guardPoint(point);
    CGEventRef press = CGEventCreateMouseEvent(source, down, point, which);
    CGEventRef release = CGEventCreateMouseEvent(source, up, point, which);
    if (press) CGEventSetIntegerValueField(press, kCGMouseEventClickState, i);
    if (release) CGEventSetIntegerValueField(release, kCGMouseEventClickState, i);
    post(press);
    post(release);
    if (i < presses) usleep(60 * 1000);
  }
}

// Three lines a notch, as a wheel notch scrolls on Windows. Positive dy scrolls down.
static void scroll(long x, long y, long dx, long dy) {
  CGPoint point = toPoints(mainDisplay(), x, y);
  guardPoint(point);
  pointTo(point);
  for (long i = 0; i < labs(dy) + labs(dx); i++) {
    guardPoint(point);
    BOOL vertical = i < labs(dy);
    int32_t step = vertical ? (dy > 0 ? -3 : 3) : (dx > 0 ? -3 : 3);
    CGEventRef wheel = vertical
                           ? CGEventCreateScrollWheelEvent(source, kCGScrollEventUnitLine, 1, step)
                           : CGEventCreateScrollWheelEvent(source, kCGScrollEventUnitLine, 2, 0, step);
    if (wheel) CGEventSetLocation(wheel, point);
    post(wheel);
    usleep(15 * 1000);
  }
}

static void keyStroke(CGKeyCode code, CGEventFlags flags) {
  CGEventRef down = CGEventCreateKeyboardEvent(source, code, true);
  CGEventRef up = CGEventCreateKeyboardEvent(source, code, false);
  if (down) CGEventSetFlags(down, flags);
  if (up) CGEventSetFlags(up, flags);
  post(down);
  post(up);
}

static void type(NSString *text) {
  for (NSUInteger at = 0; at < text.length;) {
    NSRange range = [text rangeOfComposedCharacterSequenceAtIndex:at];
    at = NSMaxRange(range);
    NSString *piece = [text substringWithRange:range];
    if ([piece isEqualToString:@"\r"]) continue;
    guardFocus();
    if ([piece isEqualToString:@"\n"] || [piece isEqualToString:@"\r\n"]) {
      keyStroke(kVK_Return, 0);
    } else if ([piece isEqualToString:@"\t"]) {
      keyStroke(kVK_Tab, 0);
    } else {
      // A key event carries at most 20 UTF-16 units of text.
      UniChar units[20];
      NSUInteger length = MIN(piece.length, 20);
      [piece getCharacters:units range:NSMakeRange(0, length)];
      CGEventRef down = CGEventCreateKeyboardEvent(source, 0, true);
      CGEventRef up = CGEventCreateKeyboardEvent(source, 0, false);
      if (down) {
        CGEventSetFlags(down, 0);
        CGEventKeyboardSetUnicodeString(down, length, units);
      }
      if (up) {
        CGEventSetFlags(up, 0);
        CGEventKeyboardSetUnicodeString(up, length, units);
      }
      post(down);
      post(up);
    }
    usleep(4 * 1000);
  }
}

// Which key of the current keyboard layout types a character, and whether it needs shift. The
// layout decides: on a French keyboard the key that types "a" is not the US one, and pressing
// the US key with Command would be Command-Q.
static BOOL layoutKey(unichar ch, CGKeyCode *code, BOOL *shift) {
  TISInputSourceRef layoutSource = TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
  if (!layoutSource) return NO;
  CFDataRef data = TISGetInputSourceProperty(layoutSource, kTISPropertyUnicodeKeyLayoutData);
  BOOL found = NO;
  if (data) {
    const UCKeyboardLayout *layout = (const UCKeyboardLayout *)CFDataGetBytePtr(data);
    for (int shifted = 0; shifted < 2 && !found; shifted++) {
      for (UInt16 key = 0; key < 128 && !found; key++) {
        UInt32 dead = 0;
        UniChar out[4];
        UniCharCount length = 0;
        UInt32 modifiers = shifted ? (shiftKey >> 8) & 0xFF : 0;
        if (UCKeyTranslate(layout, key, kUCKeyActionDown, modifiers, LMGetKbdType(),
                           kUCKeyTranslateNoDeadKeysBit, &dead, 4, &length, out) == noErr &&
            length == 1 && out[0] == ch) {
          *code = key;
          *shift = shifted == 1;
          found = YES;
        }
      }
    }
  }
  CFRelease(layoutSource);
  return found;
}

static BOOL namedKey(NSString *name, CGKeyCode *code) {
  static NSDictionary<NSString *, NSNumber *> *keys;
  if (!keys)
    keys = @{
      @"enter" : @(kVK_Return), @"tab" : @(kVK_Tab), @"escape" : @(kVK_Escape),
      @"backspace" : @(kVK_Delete), @"delete" : @(kVK_ForwardDelete), @"insert" : @(kVK_Help),
      @"space" : @(kVK_Space), @"up" : @(kVK_UpArrow), @"down" : @(kVK_DownArrow),
      @"left" : @(kVK_LeftArrow), @"right" : @(kVK_RightArrow), @"home" : @(kVK_Home),
      @"end" : @(kVK_End), @"pageup" : @(kVK_PageUp), @"pagedown" : @(kVK_PageDown),
      @"capslock" : @(kVK_CapsLock), @"contextmenu" : @(kVK_ContextualMenu),
      @"f1" : @(kVK_F1), @"f2" : @(kVK_F2), @"f3" : @(kVK_F3), @"f4" : @(kVK_F4),
      @"f5" : @(kVK_F5), @"f6" : @(kVK_F6), @"f7" : @(kVK_F7), @"f8" : @(kVK_F8),
      @"f9" : @(kVK_F9), @"f10" : @(kVK_F10), @"f11" : @(kVK_F11), @"f12" : @(kVK_F12),
      @"f13" : @(kVK_F13), @"f14" : @(kVK_F14), @"f15" : @(kVK_F15), @"f16" : @(kVK_F16),
      @"f17" : @(kVK_F17), @"f18" : @(kVK_F18), @"f19" : @(kVK_F19), @"f20" : @(kVK_F20),
    };
  NSNumber *found = keys[name];
  if (found) *code = (CGKeyCode)found.unsignedShortValue;
  return found != nil;
}

static void press(NSArray<NSString *> *modifiers, NSString *key) {
  static NSDictionary<NSString *, NSArray<NSNumber *> *> *held;
  if (!held)
    held = @{
      @"ctrl" : @[ @(kVK_Control), @(kCGEventFlagMaskControl) ],
      @"shift" : @[ @(kVK_Shift), @(kCGEventFlagMaskShift) ],
      @"alt" : @[ @(kVK_Option), @(kCGEventFlagMaskAlternate) ],
      @"meta" : @[ @(kVK_Command), @(kCGEventFlagMaskCommand) ],
    };
  NSMutableArray<NSString *> *names = [NSMutableArray array];
  for (NSString *name in modifiers) {
    if (!held[name]) fail([NSString stringWithFormat:@"\"%@\" cannot be held.", name]);
    if (![names containsObject:name]) [names addObject:name];
  }
  CGKeyCode code = 0;
  BOOL shift = NO;
  if (!namedKey(key, &code) &&
      !(key.length == 1 && layoutKey([key characterAtIndex:0], &code, &shift)))
    fail([NSString stringWithFormat:@"This keyboard has no key for \"%@\".", key]);
  if (shift && ![names containsObject:@"shift"]) [names addObject:@"shift"];
  guardFocus();
  CGEventFlags flags = 0;
  for (NSString *name in names) {
    flags |= held[name][1].unsignedLongLongValue;
    CGEventRef down = CGEventCreateKeyboardEvent(source, held[name][0].unsignedShortValue, true);
    if (down) CGEventSetFlags(down, flags);
    post(down);
  }
  keyStroke(code, flags);
  for (NSString *name in names.reverseObjectEnumerator) {
    flags &= ~held[name][1].unsignedLongLongValue;
    CGEventRef up = CGEventCreateKeyboardEvent(source, held[name][0].unsignedShortValue, false);
    if (up) CGEventSetFlags(up, flags);
    post(up);
  }
}

void input(NSString *op, NSDictionary *request) {
  if (!source) source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  if ([op isEqualToString:@"click"])
    click(number(request, @"x"), number(request, @"y"), string(request, @"button"),
          number(request, @"count"));
  else if ([op isEqualToString:@"scroll"])
    scroll(number(request, @"x"), number(request, @"y"), number(request, @"dx"),
           number(request, @"dy"));
  else if ([op isEqualToString:@"type"])
    type(string(request, @"text"));
  else {
    NSMutableArray<NSString *> *modifiers = [NSMutableArray array];
    id list = request[@"modifiers"];
    if ([list isKindOfClass:[NSArray class]])
      for (id name in list)
        if ([name isKindOfClass:[NSString class]]) [modifiers addObject:name];
    press(modifiers, string(request, @"key"));
  }
}
