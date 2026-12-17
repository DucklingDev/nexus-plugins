// Obsidian supplies this module at runtime. Its npm package only contains types.
export class Plugin {}
export const Platform = {isMobile:true};
export const setIcon = () => {};
export const setTooltip = () => {};
export const getIcon = () => true;
export class Menu {
  static actions = [];
  static titles = [];
  addSeparator(){}
  showAtPosition(){}
  addItem(fn){
    const item={setTitle(title){Menu.titles.push(title);return item},setIcon(){return item},onClick(cb){Menu.actions.push(cb);return item}};
    fn(item);
  }
  showAtMouseEvent(){}
}
