/**
 * A real reply that showed raw TeX in the app on 18 Dec (a gradient-descent lesson): inline `$…$`
 * formulas, `$$` alone on a line around display formulas, one display formula over three lines,
 * and a price-like `$-0.8$` in prose. Tests and the gallery draw exactly this text.
 */
export const GRADIENT_REPLY = String.raw`Here's a short gradient descent lesson that uses all four: LaTeX, two diagrams, and two visual blocks.

### 1. The math

Take the simplest convex function, $f(x) = x^2$, with derivative $f'(x) = 2x$. Gradient descent with learning rate $\eta$ updates like this:

$$
x_{n+1} = x_n - \eta \, f'(x_n) = x_n - 2\eta x_n = (1 - 2\eta)\, x_n
$$

Unroll the recursion and you get a closed form:

$$
x_n = (1 - 2\eta)^n \, x_0
\qquad\Longrightarrow\qquad
f(x_n) = (1 - 2\eta)^{2n} \, x_0^2
$$

So it converges exactly when the factor shrinks things:

$$
|1 - 2\eta| < 1 \iff 0 < \eta < 1
$$

To push the loss below a tolerance $\varepsilon$, you need:

$$
n > \frac{\ln\!\left(\varepsilon / x_0^2\right)}{2 \ln |1 - 2\eta|}
$$

When $\eta = 0.9$ (factor $-0.8$) the iterate flips sign every step but still shrinks.`

/** The inline formulas of GRADIENT_REPLY, in order. */
export const GRADIENT_INLINE = [
  'f(x) = x^2',
  "f'(x) = 2x",
  String.raw`\eta`,
  String.raw`\varepsilon`,
  String.raw`\eta = 0.9`,
  '-0.8',
]

/** How many display formulas GRADIENT_REPLY has. */
export const GRADIENT_DISPLAY = 4
