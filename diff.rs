// Myers greedy diff, exact makefun-diff tie-break, for wasm32.
// Layout in one static buffer BUF (i32s): a[0..n], b[n..n+m], ops[n+m..n+m+ops].
// JS copies the interned line ids in, calls diff(n, m), reads ops back:
// one i32 per line of the script: 0 = keep, 1 = delete, 2 = insert.
// Returns the op count, or a negative number on error (caller falls back).
// V history lives in a static Vec reused across calls (capacity kept).

static mut BUF: [i32; 200_000] = [0; 200_000];
static mut HIST: Vec<u16> = Vec::new();

#[no_mangle]
pub extern "C" fn buf_ptr() -> *mut i32 {
    unsafe { BUF.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn diff(n: i32, m: i32) -> i32 {
    if n < 0 || m < 0 || n >= 65535 || m >= 65535 || (n as usize) + (m as usize) > 90_000 {
        return -1;
    }
    let n = n as usize;
    let m = m as usize;
    let base = unsafe { BUF.as_mut_ptr() };
    let a = base as *const i32;
    let b = unsafe { base.add(n) as *const i32 };
    let out = unsafe { base.add(n + m) };

    let hist: &mut Vec<u16> = unsafe { &mut *core::ptr::addr_of_mut!(HIST) };
    hist.clear();
    // Pre-reserve the history once per process: D is ~7% of n+m on the
    // generator's cases, so one big allocation beats growing it row by row
    // (each regrow recopies everything written so far).
    {
        let d_est = ((n + m) / 14).clamp(512, 8192);
        let want = (d_est + 1) * (d_est + 1);
        if hist.capacity() < want {
            hist.reserve(want - hist.len());
        }
    }
    // V history, flat: row d starts at d*d, length 2d+1, diagonal k at d*d + (k+d).
    unsafe {
        let mut x: usize = 0;
        let mut y: usize = 0;
        while x < n && y < m && *a.add(x) == *b.add(y) {
            x += 1;
            y += 1;
        }
        hist.push(x as u16);
        if x >= n && y >= m {
            return 0;
        }
        let mut d_final: i32 = -1;
        let mut k_final: i32 = 0;
        let mut d: i32 = 1;
        'outer: loop {
            if d as usize > n + m {
                return -2;
            }
            let prev_off = ((d - 1) * (d - 1)) as usize;
            let base_off = (d * d) as usize;
            let need = base_off + (2 * d + 1) as usize;
            if hist.capacity() < need {
                hist.reserve(need - hist.len());
            }
            let hp = hist.as_mut_ptr();
            // No bulk fill: every diagonal below writes its slot (xx, or -1
            // when it has no candidate), so no stale value is ever read.
            hist.set_len(need);
            let prev = hp.add(prev_off);
            let cur = hp.add(base_off);
            // k = -d: only the insertion candidate (prev[0]); 0xFFFF is undefined.
            {
                let add = *prev.add(0) as i32;
                let can_add = add != 0xFFFF && add - (-d) - 1 < m as i32;
                if !can_add {
                    *cur.add(0) = 0xFFFF;
                }
                if can_add {
                    let mut xx = add as usize;
                    let mut yy: i32 = xx as i32 - (-d);
                    while xx < n && yy >= 0 && (yy as usize) < m && *a.add(xx) == *b.add(yy as usize) {
                        xx += 1;
                        yy += 1;
                    }
                    *cur.add(0) = xx as u16;
                    if xx >= n && yy >= m as i32 {
                        d_final = d;
                        k_final = -d;
                        break 'outer;
                    }
                }
            }
            // Interior k = -d+2 ..= d-2, step 2: rem = prev[i], add = prev[i+2], i steps by 2.
            // The add of one k is the rem of the next, so carry it across.
            let mut i = 0usize; // index of rem in prev row
            let mut k = -d + 2;
            while k <= d - 2 {
                let rem = *prev.add(i) as i32;
                let add = *prev.add(i + 2) as i32;
                let can_remove = rem != 0xFFFF && (rem as usize) < n;
                let can_add = add != 0xFFFF && add - k - 1 < m as i32;
                if !can_remove && !can_add {
                    *cur.add((k + d) as usize) = 0xFFFF;
                }
                if can_remove || can_add {
                    let by_del: i32 = if can_remove { rem + 1 } else { -2 };
                    let by_ins: i32 = if can_add { add } else { -2 };
                    let mut xx: usize = if by_del >= by_ins {
                        (rem + 1) as usize
                    } else {
                        add as usize
                    };
                    let mut yy: i32 = xx as i32 - k;
                    while xx < n && yy >= 0 && (yy as usize) < m && *a.add(xx) == *b.add(yy as usize) {
                        xx += 1;
                        yy += 1;
                    }
                    *cur.add((k + d) as usize) = xx as u16;
                    if xx >= n && yy >= m as i32 {
                        d_final = d;
                        k_final = k;
                        break 'outer;
                    }
                }
                i += 2;
                k += 2;
            }
            // k = d: only the deletion candidate (prev[2d-2]).
            {
                let rem = *prev.add((2 * d - 2) as usize) as i32;
                let can_remove = rem != 0xFFFF && (rem as usize) < n;
                if !can_remove {
                    *cur.add((2 * d) as usize) = 0xFFFF;
                }
                if can_remove {
                    let mut xx = (rem + 1) as usize;
                    let mut yy: i32 = xx as i32 - d;
                    while xx < n && yy >= 0 && (yy as usize) < m && *a.add(xx) == *b.add(yy as usize) {
                        xx += 1;
                        yy += 1;
                    }
                    *cur.add((2 * d) as usize) = xx as u16;
                    if xx >= n && yy >= m as i32 {
                        d_final = d;
                        k_final = d;
                        break 'outer;
                    }
                }
            }
            d += 1;
        }

        // Backtrack through the stored Vs, same comparison as the forward step.
        let hp = hist.as_mut_ptr();
        let mut ops: Vec<i32> = Vec::with_capacity(n + m);
        let mut k = k_final;
        let mut xx =
            *hp.add((d_final * d_final) as usize + (k_final + d_final) as usize) as usize;
        let mut dd = d_final;
        while dd > 0 {
            let prev_off = ((dd - 1) * (dd - 1)) as usize;
            let prev = hp.add(prev_off);
            let ri = k + dd - 2;
            let rem: i32 = if ri >= 0 {
                *prev.add(ri as usize) as i32
            } else {
                0xFFFF
            };
            let ai = k + dd;
            let add: i32 = if ai < 2 * dd - 1 {
                *prev.add(ai as usize) as i32
            } else {
                0xFFFF
            };
            let can_remove = rem != 0xFFFF && (rem as usize) < n;
            let can_add = add != 0xFFFF && add - k - 1 < m as i32;
            let by_del: i32 = if can_remove { rem + 1 } else { -2 };
            let by_ins: i32 = if can_add { add } else { -2 };
            if by_del >= by_ins {
                let x0 = (rem + 1) as usize;
                for _ in 0..(xx - x0) {
                    ops.push(0);
                }
                ops.push(1);
                k -= 1;
                xx = rem as usize;
            } else {
                let x0 = add as usize;
                for _ in 0..(xx - x0) {
                    ops.push(0);
                }
                ops.push(2);
                k += 1;
                xx = add as usize;
            }
            dd -= 1;
        }
        for _ in 0..xx {
            ops.push(0);
        }
        let count = ops.len();
        for (idx, op) in ops.iter().rev().enumerate() {
            *out.add(idx) = *op;
        }
        count as i32
    }
}
