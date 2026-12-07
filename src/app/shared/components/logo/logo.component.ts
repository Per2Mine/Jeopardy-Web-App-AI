import { Component, input, computed } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GameMode } from '../../../core/services/quiz.service';

@Component({
  selector: 'app-logo',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './logo.component.html',
  styleUrl: './logo.component.css'
})
export class LogoComponent {
  size = input<'sm' | 'md' | 'lg'>('md');
  clickable = input<boolean>(true);
  mode = input<GameMode>('jeopardy');

  logoClass = computed(() => {
    if (this.mode() === 'was_letzte_preis') {
      const priceSizeClasses = {
        sm: 'text-base md:text-lg tracking-wide',
        md: 'text-2xl md:text-[28px] tracking-wider',
        lg: 'text-3xl sm:text-4xl lg:text-[44px] tracking-wider'
      };
      return priceSizeClasses[this.size()];
    }

    const sizeClasses = {
      sm: 'text-xl tracking-wider',
      md: 'text-3xl md:text-4xl tracking-widest',
      lg: 'text-5xl md:text-6xl lg:text-7xl tracking-widest'
    };
    return sizeClasses[this.size()];
  });
}
