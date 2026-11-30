//! Native tab placement, shared by layout, tab selection and load completion.
//! Each native adapter supplies a consistent screen coordinate space for both
//! measurement and placement. AppKit uses points across displays.

#[derive(Debug, PartialEq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// AppKit reports its unobscured layout rectangle in global bottom-left points.
/// Keep the shared placement math top-down and round each edge inward.
#[cfg(any(target_os = "macos", test))]
pub fn appkit_viewport(x: f64, y: f64, width: f64, height: f64) -> ([i32; 2], [u32; 2]) {
    let left = x.ceil();
    let top = (y + height).floor();
    (
        [left as i32, -top as i32],
        [((x + width).floor() - left) as u32, (top - y.ceil()) as u32],
    )
}

#[cfg(any(target_os = "macos", test))]
pub fn appkit_frame(b: &Bounds) -> [f64; 4] {
    [
        f64::from(b.x),
        -f64::from(b.y) - f64::from(b.height),
        f64::from(b.width),
        f64::from(b.height),
    ]
}

pub fn bounds(
    active: bool,
    slot: Option<[f64; 4]>,
    origin: [i32; 2],
    viewport: [u32; 2],
    scale: f64,
) -> Option<Bounds> {
    let [x, y, width, height] = slot?;
    if !active
        || ![x, y, width, height, scale].iter().all(|v| v.is_finite())
        || scale <= 0.0
        || width <= 0.0
        || height <= 0.0
    {
        return None;
    }
    // Round inward and clip to wallet content. Never extend the native page
    // into chrome above the measured slot or beyond the wallet's bottom edge.
    let left = (x * scale).max(0.0).ceil();
    let top = (y * scale).max(0.0).ceil();
    let right = ((x + width) * scale).min(viewport[0] as f64).floor();
    let bottom = ((y + height) * scale).min(viewport[1] as f64).floor();
    let screen_x = origin[0] as f64 + left;
    let screen_y = origin[1] as f64 + top;
    if right <= left
        || bottom <= top
        || screen_x < i32::MIN as f64
        || screen_x > i32::MAX as f64
        || screen_y < i32::MIN as f64
        || screen_y > i32::MAX as f64
    {
        return None;
    }
    Some(Bounds {
        x: screen_x as i32,
        y: screen_y as i32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

pub trait Surface {
    fn close(&self) -> Result<(), String>;
    fn hide(&self) -> Result<(), String>;
    fn set_bounds(&self, bounds: Bounds) -> Result<(), String>;
    fn show(&self) -> Result<(), String>;
}

/// Always attempt close even when hide fails, and never turn either native
/// failure into a successful lifecycle acknowledgement.
pub fn retire(surface: &impl Surface) -> Result<(), String> {
    let hidden = surface.hide();
    let closed = surface.close();
    closed?;
    hidden
}

pub fn place(surface: &impl Surface, bounds: Option<Bounds>, raise: bool) -> Result<(), String> {
    let Some(b) = bounds else {
        return surface.hide();
    };
    surface.set_bounds(b)?;
    // show also raises an already-visible tab covered by the wallet during URL
    // entry. Move events never raise and no placement steals keyboard focus.
    if raise {
        surface.show()?;
    }
    Ok(())
}

/// Called while holding the selection lock. A delayed command supplies the
/// current selection, never the previous/target pair it captured before waiting.
pub fn reconcile<S: Surface>(
    windows: &[(String, S)],
    active: Option<&str>,
    bounds: Option<Bounds>,
) -> Result<(), String> {
    for (id, window) in windows {
        if Some(id.as_str()) != active {
            window.hide()?;
        }
    }
    if let Some((_, window)) = windows.iter().find(|(id, _)| Some(id.as_str()) == active) {
        place(window, bounds, true)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    #[derive(Default)]
    struct Fake {
        events: RefCell<Vec<String>>,
        fail_position: bool,
        visible: Cell<bool>,
    }
    impl Surface for Fake {
        fn close(&self) -> Result<(), String> {
            self.visible.set(false);
            Ok(())
        }
        fn hide(&self) -> Result<(), String> {
            self.visible.set(false);
            self.events.borrow_mut().push("hide".into());
            Ok(())
        }
        fn set_bounds(
            &self,
            Bounds {
                x,
                y,
                width: w,
                height: h,
            }: Bounds,
        ) -> Result<(), String> {
            self.events.borrow_mut().push(format!("size:{w},{h}"));
            self.events.borrow_mut().push(format!("position:{x},{y}"));
            if self.fail_position {
                Err("position refused".into())
            } else {
                Ok(())
            }
        }
        fn show(&self) -> Result<(), String> {
            self.visible.set(true);
            self.events.borrow_mut().push("show".into());
            Ok(())
        }
    }
    fn measured() -> Option<Bounds> {
        bounds(
            true,
            Some([0.0, 80.0, 600.0, 420.0]),
            [240, 160],
            [1200, 1000],
            2.0,
        )
    }
    #[test]
    fn macos_page_starts_below_the_address_field_in_the_unobscured_wallet_viewport() {
        // AppKit readback on a secondary screen: the WKWebView covers 717 pt,
        // the DOM viewport covers 685 pt. The address field ends at DOM y=46.
        let (origin, size) = appkit_viewport(-2226.0, 61.0, 1011.0, 685.0);
        let b = bounds(true, Some([206.0, 53.0, 789.0, 620.0]), origin, size, 1.0).unwrap();
        let [x, y, width, height] = appkit_frame(&b);
        assert_eq!([x, y, width, height], [-2020.0, 73.0, 789.0, 620.0]);
        assert_eq!((61.0 + 685.0 - 46.0) - (y + height), 7.0);
        // Fullscreen can remove that inset. The same layout conversion applies.
        assert_eq!(
            appkit_viewport(0.0, 0.0, 1512.0, 982.0),
            ([0, -982], [1512, 982])
        );
        assert_eq!(
            appkit_viewport(-10.5, 9.5, 401.0, 300.0),
            ([-10, -309], [400, 299])
        );
    }

    #[test]
    fn placement_preserves_toolbar_and_parent_content_origin_at_retina_scale() {
        assert_eq!(
            measured(),
            Some(Bounds {
                x: 240,
                y: 320,
                width: 1200,
                height: 840
            })
        );
        assert_eq!(
            bounds(
                true,
                Some([10.0, 80.0, 600.0, 420.0]),
                [-1600, -200],
                [800, 600],
                1.0
            ),
            Some(Bounds {
                x: -1590,
                y: -120,
                width: 600,
                height: 420
            })
        );
    }
    #[test]
    fn navigation_completion_and_tab_switch_position_before_raising_visible_page() {
        let page = Fake::default();
        place(&page, measured(), true).unwrap();
        place(&page, measured(), true).unwrap();
        assert_eq!(
            *page.events.borrow(),
            [
                "size:1200,840",
                "position:240,320",
                "show",
                "size:1200,840",
                "position:240,320",
                "show"
            ]
        );
    }
    #[test]
    fn hidden_approval_route_background_tab_or_unmeasured_frame_never_raise() {
        for target in [
            bounds(
                false,
                Some([0.0, 80.0, 600.0, 420.0]),
                [0, 0],
                [1200, 1000],
                2.0,
            ),
            bounds(true, None, [0, 0], [1200, 1000], 2.0),
            bounds(true, Some([0.0; 4]), [0, 0], [1200, 1000], 2.0),
        ] {
            let page = Fake::default();
            place(&page, target, true).unwrap();
            assert_eq!(*page.events.borrow(), ["hide"]);
        }
    }
    #[test]
    fn moving_wallet_does_not_raise_or_hide_the_surface() {
        let page = Fake::default();
        place(&page, measured(), false).unwrap();
        assert_eq!(*page.events.borrow(), ["size:1200,840", "position:240,320"]);
    }
    #[test]
    fn invalid_and_outside_slots_hide_and_fractional_edges_clip_inward() {
        for slot in [
            [0.0, f64::NAN, 40.0, 40.0],
            [0.0, 0.0, -1.0, 20.0],
            [0.0, 200.0, 20.0, 40.0],
        ] {
            assert!(bounds(true, Some(slot), [0, 0], [100, 100], 1.0).is_none());
        }
        assert_eq!(
            bounds(
                true,
                Some([0.1, 20.1, 110.0, 110.0]),
                [0, 0],
                [100, 100],
                1.5
            ),
            Some(Bounds {
                x: 1,
                y: 31,
                width: 99,
                height: 69
            })
        );
    }
    #[test]
    fn failed_position_never_shows_page_at_stale_location() {
        let page = Fake {
            fail_position: true,
            ..Default::default()
        };
        assert!(place(&page, measured(), true).is_err());
        assert!(!page.events.borrow().iter().any(|s| s == "show"));
    }
    #[test]
    fn delayed_switch_reconciles_latest_selection_without_hiding_it() {
        let windows = vec![
            ("a".to_owned(), Fake::default()),
            ("b".to_owned(), Fake::default()),
        ];
        let selection = RefCell::new("a");
        // A->B updates selection and pauses before native work. B->A then
        // completes its native work first. The delayed A->B must reconcile A.
        *selection.borrow_mut() = "b";
        let delayed_switch = || reconcile(&windows, Some(*selection.borrow()), measured());
        *selection.borrow_mut() = "a";
        reconcile(&windows, Some(*selection.borrow()), measured()).unwrap();
        delayed_switch().unwrap();
        assert!(windows[0].1.visible.get());
        assert!(!windows[1].1.visible.get());
        // Approval hiding wins even when a delayed switch completes afterward.
        reconcile(&windows, Some(*selection.borrow()), None).unwrap();
        assert!(windows.iter().all(|(_, window)| !window.visible.get()));
    }
    #[test]
    fn building_tab_reconciles_only_when_its_current_window_exists() {
        let mut windows = vec![("a".to_owned(), Fake::default())];
        reconcile(&windows, Some("b"), measured()).unwrap();
        assert!(!windows[0].1.visible.get());
        windows.push(("b".to_owned(), Fake::default()));
        reconcile(&windows, Some("b"), measured()).unwrap();
        assert!(!windows[0].1.visible.get());
        assert!(windows[1].1.visible.get());
        // An older construction finishing after selection changed cannot adopt
        // its own stale target or hide the newer selected window.
        reconcile(&windows, Some("a"), measured()).unwrap();
        reconcile(&windows, Some("a"), measured()).unwrap();
        assert!(windows[0].1.visible.get());
        assert!(!windows[1].1.visible.get());
    }
}
