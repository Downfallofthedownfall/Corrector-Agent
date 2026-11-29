# Physics checklist

- Coordinate system and positive direction first, then signed equations. Initial conditions must match the chosen direction: "moving towards equilibrium" means $\dot x(0)$ and $x(0)$ have opposite signs.
- Free-body diagrams: every force with a direction. The normal force is perpendicular to the contact surface and points **towards the body under study**; friction opposes the relative motion or its tendency.
- Vectors vs scalars: a dot product is a scalar; never "vector = scalar"; do not mix component and vector equations.
- Polar/cylindrical coordinates: $\vec e_r=(\cos\varphi,\sin\varphi)$, $\vec e_\varphi=(-\sin\varphi,\cos\varphi)$, $\dot{\vec e}_r=\dot\varphi\,\vec e_\varphi$, $\dot{\vec e}_\varphi=-\dot\varphi\,\vec e_r$; acceleration $(\ddot r-r\dot\varphi^2)\vec e_r+(2\dot r\dot\varphi+r\ddot\varphi)\vec e_\varphi$. Differentiating the tuple $(r,\varphi)$ component-wise is wrong.
- Spherical coordinates: the polar angle $\theta$ is measured from the $z$ axis; latitude $=90°-\theta$; angles in sketches must match the definition.
- Newton's laws must be cited correctly. "Gravity equals gravitation" is not the third law; equilibrium only needs $\sum\vec F=0$.
- Energy: work of non-conservative forces is accounted for separately; for a maximum speed, argue where $a=0$.
- Oscillations: do not confuse $\omega$, $f$ and $T$; "frequency" asks for Hz. Damped amplitude $\propto e^{-\gamma t}$ with $\gamma=b/(2m)$; relate $T_d$ to $T_0$ explicitly.
- Conservative fields: the criterion is "a potential exists" or "curl is zero on a simply connected domain"; one closed path with zero work is not sufficient.
- Approximations (e.g. small angle) must be stated and justified; significant figures must be reasonable.
- Units: carry units throughout, or declare "units omitted below" at the start; convert powers too (Å² → m²).
- Limits: write $\lim$ only where needed (expression undefined at that point); at points of continuity substitute directly.
