import { afterNextRender, Directive, ElementRef, inject, Injector } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

// The sidenav content, not the browser window, scrolls across routed pages.
@Directive({ selector: '[appPageScroll]' })
export class PageScrollDirective {
  constructor() {
    const element = inject(ElementRef<HTMLElement>).nativeElement;
    const injector = inject(Injector);
    const router = inject(Router);
    const positions = new Map<number, number>();
    let currentId = router.lastSuccessfulNavigation?.id;
    let targetTop = 0;

    router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationStart) {
        if (currentId !== undefined) {
          positions.set(currentId, element.scrollTop);
        }
        const restoredId = event.restoredState?.navigationId;
        targetTop = restoredId === undefined ? 0 : positions.get(restoredId) ?? 0;
      } else if (event instanceof NavigationEnd) {
        currentId = event.id;
        const top = targetTop;
        afterNextRender(() => {
          if (currentId === event.id) element.scrollTop = top;
        }, { injector });
      }
    });
  }
}
