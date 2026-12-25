import * as THREE_ from 'three';
import { MapWorld } from './scene.js';
import { T } from './terrain.js';
import { Builder } from './builder.js';
import { facadeMaterial, ST } from './facade.js';
import { M as assets, loadAssets, vehicle, makePerson, animatePerson } from './models.js';
import { carGeo, ferryGeo, tramGeo, busGeo, propGeo } from './nature.js';
window.THREE = window.THREE && window.THREE.REVISION === '188' ? window.THREE : { ...THREE_ };
window.CTEngine = { MapWorld, T, Builder, facadeMaterial, ST, carGeo, ferryGeo, tramGeo, busGeo, propGeo, assets, loadAssets, vehicle, makePerson, animatePerson, REVISION: THREE_.REVISION };
