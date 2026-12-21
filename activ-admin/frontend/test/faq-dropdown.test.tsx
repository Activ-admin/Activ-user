import {render,screen,fireEvent} from '@testing-library/react';
import {it,expect,vi} from 'vitest';
import {AdminDropdown} from '../src/screens/AdminDropdown';

it('selects the edit FAQ category independently of the add form',()=>{
  const edit = vi.fn();
  const props = {label:'Category', options:['Players','Venue partners','Platform & Support'], value:'Players'};
  render(<><AdminDropdown {...props} onChange={vi.fn()}/><AdminDropdown {...props} onChange={edit}/></>);
  const [add,update] = screen.getAllByRole('combobox',{name:'Category'});
  fireEvent.click(update);
  expect(add).toHaveAttribute('aria-expanded','false');
  fireEvent.click(screen.getByRole('option',{name:'Platform & Support'}));
  expect(edit).toHaveBeenCalledWith('Platform & Support');
  expect(update).toHaveAttribute('aria-expanded','false');
});
