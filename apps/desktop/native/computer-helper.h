// Shared between the two parts of the macOS computer-use helper: computer-helper.m (requests,
// the screen and its pictures) and computer-input.m (pointer and keyboard input).

#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>

typedef struct {
  CGRect bounds; // points, global coordinates (origin top left of the main display)
  size_t width, height; // physical pixels
} Display;

// The app's own processes, named by the request being answered.
extern NSArray<NSNumber *> *protectedPids;

void fail(NSString *message) __attribute__((noreturn));
BOOL isProtectedPid(pid_t pid);
void requireProtect(NSString *what);
Display mainDisplay(void);
NSArray<NSDictionary *> *windowsOnScreen(void);
CGRect windowBounds(NSDictionary *window);
BOOL ownedByApp(NSDictionary *window);
BOOL isPill(NSDictionary *window);
long number(NSDictionary *request, NSString *name);
NSString *string(NSDictionary *request, NSString *name);

// computer-input.m
void requireInputAccess(void);
// Sends a click, scroll, type or key request; the caller has checked the lock and the list.
void input(NSString *op, NSDictionary *request);
